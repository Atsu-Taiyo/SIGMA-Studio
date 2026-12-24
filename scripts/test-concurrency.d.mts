export interface VitestMaxWorkersOptions {
  defaultMax?: number;
  busyMax?: number;
  overloadedMax?: number;
  env?: NodeJS.ProcessEnv;
  load1m?: number;
  cpuCount?: number;
}

export interface VitestTestTimeoutOptions {
  defaultMs?: number;
  env?: NodeJS.ProcessEnv;
}

export function resolveVitestMaxWorkers(options?: VitestMaxWorkersOptions): number;
export function resolveVitestTestTimeout(options?: VitestTestTimeoutOptions): number;
