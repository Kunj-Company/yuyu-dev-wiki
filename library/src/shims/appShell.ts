export type ShellOrganisation = {
  slug: string;
  name: string;
  logoUrl: string | null;
  role: "OWNER" | "ADMIN" | "MEMBER" | "COLLABORATOR" | string;
  /** The member's active custom role name, shown instead of "Member". */
  customRoleName?: string | null;
  /** Which organisation menu items the person's permissions open (the pages re-check). */
  nav?: { eventGroups: boolean; analytics: boolean; settings: boolean };
  pendingApprovals: number;
};
export type ShellUser = { name: string | null; email: string | null; image: string | null };
