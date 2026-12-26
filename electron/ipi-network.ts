// The renderer and the signing process use the same release identity.
export const IPI_CHAIN_ID = "ipi-r1-finance-37905100-1";
export const IPI_NETWORK_NAME = "IPI R1 Finance";
export const IPI_REST_TUNNEL = "http://127.0.0.1:11317";

// Only the recorded loopback tunnel can use plain HTTP.
export function ipiRestOrigin(raw: unknown): string {
  if (typeof raw === "string") {
    const url = new URL(raw);
    if ((url.protocol === "https:" || url.origin === IPI_REST_TUNNEL) &&
        (raw === url.origin || raw === url.origin + "/") && !url.hostname.endsWith("-testnet.ipi.io")) {
      return url.origin;
    }
  }
  throw new Error("Use a trusted R1 HTTPS origin or the IPI REST tunnel");
}
