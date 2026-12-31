// Stories name their tokens; the relay takes only hexadecimal ones. The fake Apple reads them back.
const HEX_LENGTH = 64;

export const apnsToken = (name: string): string =>
  Array.from(new TextEncoder().encode(name), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .padStart(HEX_LENGTH, "0");

export const withReadableToken = (url: string): string =>
  url.replace(/[0-9a-f]{64,}$/, (hex) =>
    new TextDecoder().decode(
      Uint8Array.from(hex.replace(/^(?:00)+/, "").match(/../g) ?? [], (byte) =>
        Number.parseInt(byte, 16),
      ),
    ),
  );
