export interface V2Bootstrap {
  version: 'v2';
  state: 'unconfigured';
  schemaVersion: number;
  instanceId: string;
}

export interface V2Failure {
  error: { code: string; message: string; retryable: boolean };
}
