const AUTH_INPUTS = ['auto', 'oidc', 'key', 'none'];
// Parses how workers prove that they belong to the run before they reach the service.
export function parseAuth(value) {
    const trimmed = value.trim();
    if (!AUTH_INPUTS.includes(trimmed)) {
        throw new Error(`Input auth must be auto, oidc, key or none, not "${value}".`);
    }
    return trimmed;
}
// Parses whether the service's traffic is encrypted. An empty input is true, which is the default.
export function parseEncrypt(value) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === '' || trimmed === 'true')
        return true;
    if (trimmed === 'false')
        return false;
    throw new Error(`Input encrypt must be true or false, not "${value}".`);
}
