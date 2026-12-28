import { z } from "zod";

export const hostedWorkspace = z.object({
  email: z.string().email(), key: z.string().min(32), generation: z.string(),
});

export interface EnterpriseMember {
  name: string;
  email: string;
  username?: string;
  department?: string;
  admin: boolean;
  disabled: boolean;
}

export interface EnterpriseWorkspace {
  name: string;
  email: string;
  description: string;
  admins: string[];
  official: boolean;
  running: boolean;
  online: boolean;
  archived: boolean;
}

export interface EnterpriseState {
  self: string;
  members: EnterpriseMember[];
  workspaces: EnterpriseWorkspace[];
  password?: string;
}
