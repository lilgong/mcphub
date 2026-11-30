export interface GithubPoolAccount {
  id: string;
  login: string;
  token: string;
  note?: string;
}
export interface GithubPoolSnapshot {
  revision: string;
  enabled?: boolean;
  accounts: GithubPoolAccount[];
}
export interface GithubPoolSummary {
  enabled: boolean;
  revision?: string;
  accounts: {
    id: string;
    login: string;
    suffix: string;
    note?: string;
    occupied: boolean;
    cooldownUntil: number;
  }[];
  activeAccounts: { id: string; login: string; tasks: number }[];
}
export interface GithubTaskLease {
  run: string;
  task: string;
  holder: string;
  account: GithubPoolAccount;
}
