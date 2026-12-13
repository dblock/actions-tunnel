import 'reflect-metadata';
export interface Certificate {
    cert: string;
    key: string;
}
export declare function certificateFingerprint(pem: string): string;
export declare function makeCertificate(now?: Date, commonName?: string): Promise<Certificate>;
