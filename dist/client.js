export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
export function message(error) {
    return error instanceof Error ? error.message : String(error);
}
