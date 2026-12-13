import type { ArtifactClient, FindOptions } from '@actions/artifact';
export declare const FILE = "endpoint.json";
export declare function artifactOf(kind: string): (name: string, attempt?: string) => string;
export declare function upload(artifact: string, content: object, artifacts: ArtifactClient, file?: string, retentionDays?: number | null): Promise<void>;
export declare function downloadFile(client: ArtifactClient, id: number, file?: string, findBy?: FindOptions['findBy']): Promise<string>;
