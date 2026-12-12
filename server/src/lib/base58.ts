/** Base58 text, as Solana addresses and signatures are written: no spaces, line breaks, slashes or punctuation. */
export const BASE58_TEXT = /^[1-9A-HJ-NP-Za-km-z]+$/;

/** A Solana address: 32 bytes in base58. */
export const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
