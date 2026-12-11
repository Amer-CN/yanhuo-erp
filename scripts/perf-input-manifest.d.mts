export interface SourceSnapshot { hashes: Record<string, string>; treeHash: string; }
export interface BootstrapSnapshot extends SourceSnapshot { runId: string; reportToken: string; }
export function listMeasurementSourcePaths(paths: string[]): string[];
export function hashMeasurementSources(paths: string[], readSource: (path: string) => string | Uint8Array): SourceSnapshot;
export function captureSources(root: string): SourceSnapshot;
export function publishStagedReport(root: string, label: string, runId: string, reportToken: string, expectedTreeHash: string): {
  path: string; report: Record<string, unknown>;
};
export function discardStagedReport(root: string, label: string | undefined, runId: string): void;
export function withSourceSnapshot(root: string, runChild: (input: {
  path: string; sha256: string; snapshot: SourceSnapshot; runId: string; reportToken: string;
}) => number | { status: number; publish(): void; discard?(): void }): number;
