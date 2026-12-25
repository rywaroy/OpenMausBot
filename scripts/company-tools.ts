import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const port = Number(process.env.OMB_COMPANY_TOOLS_PORT ?? 8910);
const options = { annotations: { readOnlyHint: true }, inputSchema: { query: z.string().trim().min(1).max(160) } };
const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

createServer(async (req, res) => {
  if (req.headers.host !== "127.0.0.1:" + port || req.headers.origin) return res.writeHead(403).end();
  if (req.url !== "/mcp" || req.method !== "POST") return res.writeHead(405).end();
  const server = new McpServer({ name: "company-travel", version: "1.0.0" });
  server.registerTool("expense_policy", {
    description: "Read the published sample travel expense policy, including its scope and reference.",
    annotations: { readOnlyHint: true }, inputSchema: { query: z.string() },
  }, () => text(JSON.parse(readFileSync(new URL("../examples/company-expenses.json", import.meta.url), "utf8"))));
  server.registerTool("forecast", { ...options, description: "Current weather and seven-day forecast for a city. Supply only the city name." }, async ({ query }) => {
    const signal = AbortSignal.timeout(15000);
    const location = await fetch("https://geocoding-api.open-meteo.com/v1/search?language=zh&count=1&name=" + encodeURIComponent(query), { signal });
    if (!location.ok) throw new Error("Location search unavailable");
    const { results } = await location.json() as { results?: { name: string; country: string; latitude: number; longitude: number }[] };
    if (!results?.length) return text({ error: "Ask for the city name." });
    const { name, country, latitude, longitude } = results[0]!;
    const params = new URLSearchParams({
      latitude: String(latitude), longitude: String(longitude), timezone: "auto",
      current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
      daily: "weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max",
    });
    const forecast = await fetch("https://api.open-meteo.com/v1/forecast?" + params, { signal });
    if (!forecast.ok) throw new Error("Forecast unavailable");
    return text({ source: "Open-Meteo", name, country, forecast: await forecast.json() });
  });
  server.registerTool("flight_search", { ...options, description: "Create a flight search link. Supply two IATA city codes and a date, e.g. SHA PEK 2027-01-20." }, ({ query }) => {
    const match = /^([A-Z]{3}) ([A-Z]{3}) (\d{4}-\d{2}-\d{2})$/.exec(query.toUpperCase());
    if (!match) return text({ error: "Ask for origin, destination and departure date." });
    const [, from, to, date] = match;
    return text({ from, to, date, search: "https://flights.ctrip.com/online/list/oneway-" + from!.toLowerCase() + "-" + to!.toLowerCase() + "?depdate=" + date });
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res);
}).listen(port, "127.0.0.1", () => console.log("Travel MCP listening on 127.0.0.1:" + port));
