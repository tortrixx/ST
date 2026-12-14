export interface AppSettings {
  adminUsername: string;
  timezone: string;
  digestHour: number | null;
  defaultCurrency: string;
  setupCompleted: boolean;
  hasThirdPartyToken: boolean;
}

export interface Bindings {
  DB: D1Database;
  ASSETS?: Fetcher;
  BOOTSTRAP_ADMIN_PASSWORD?: string;
  BOOTSTRAP_ADMIN_USERNAME?: string;
}

export interface AppVariables {
  authUser?: string;
  settings?: AppSettings;
}

export type AppEnv = {
  Bindings: Bindings;
  Variables: AppVariables;
};
