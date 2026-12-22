// AES-128 decryption in CBC mode, written here because the files are read synchronously in a
// worker, where WebCrypto is only asynchronous. Only what the UniFi backups need (#61): the
// key and the IV are known, the data is a whole number of blocks and the padding is not removed.

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);

(function buildTables() {
  // The S-box from the multiplicative inverse in GF(2^8) and the affine transformation.
  let p = 1;
  let q = 1;
  do {
    p = p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0);
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63;
    SBOX[p] = x;
    INV_SBOX[x] = p;
  } while (p !== 1);
  SBOX[0] = 0x63;
  INV_SBOX[0x63] = 0;
})();

function rotl8(x: number, shift: number): number {
  return ((x << shift) | (x >> (8 - shift))) & 0xff;
}

function xtime(x: number): number {
  return ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
}

function mul(x: number, y: number): number {
  let out = 0;
  while (y > 0) {
    if (y & 1) out ^= x;
    x = xtime(x);
    y >>= 1;
  }
  return out;
}

/** The 11 round keys of AES-128, 16 bytes each. */
function expandKey(key: Uint8Array): Uint8Array {
  if (key.length !== 16) throw new Error('AES-128 needs a key of 16 bytes');
  const w = new Uint8Array(176);
  w.set(key);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let t0 = w[i - 4]!;
    let t1 = w[i - 3]!;
    let t2 = w[i - 2]!;
    let t3 = w[i - 1]!;
    if (i % 16 === 0) {
      const tmp = t0;
      t0 = SBOX[t1]! ^ rcon;
      t1 = SBOX[t2]!;
      t2 = SBOX[t3]!;
      t3 = SBOX[tmp]!;
      rcon = xtime(rcon);
    }
    w[i] = w[i - 16]! ^ t0;
    w[i + 1] = w[i - 15]! ^ t1;
    w[i + 2] = w[i - 14]! ^ t2;
    w[i + 3] = w[i - 13]! ^ t3;
  }
  return w;
}

function decryptBlock(keys: Uint8Array, s: Uint8Array): void {
  addRoundKey(s, keys, 10);
  for (let round = 9; round >= 0; round--) {
    // Inverse ShiftRows.
    let t = s[13]!;
    s[13] = s[9]!;
    s[9] = s[5]!;
    s[5] = s[1]!;
    s[1] = t;
    t = s[2]!;
    s[2] = s[10]!;
    s[10] = t;
    t = s[6]!;
    s[6] = s[14]!;
    s[14] = t;
    t = s[3]!;
    s[3] = s[7]!;
    s[7] = s[11]!;
    s[11] = s[15]!;
    s[15] = t;
    for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]!]!;
    addRoundKey(s, keys, round);
    if (round > 0) {
      // Inverse MixColumns.
      for (let c = 0; c < 16; c += 4) {
        const a0 = s[c]!;
        const a1 = s[c + 1]!;
        const a2 = s[c + 2]!;
        const a3 = s[c + 3]!;
        s[c] = mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9);
        s[c + 1] = mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13);
        s[c + 2] = mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11);
        s[c + 3] = mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14);
      }
    }
  }
}

function addRoundKey(s: Uint8Array, keys: Uint8Array, round: number): void {
  const k = round * 16;
  for (let i = 0; i < 16; i++) s[i] = s[i]! ^ keys[k + i]!;
}

/**
 * Decrypts AES-128-CBC data without removing any padding. Extra bytes after the last whole
 * block are left out.
 */
export function aes128CbcDecrypt(data: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
  const keys = expandKey(key);
  const blocks = Math.floor(data.length / 16);
  const out = new Uint8Array(blocks * 16);
  const block = new Uint8Array(16);
  let previous = iv.slice(0, 16);
  for (let b = 0; b < blocks; b++) {
    const cipher = data.subarray(b * 16, b * 16 + 16);
    block.set(cipher);
    decryptBlock(keys, block);
    for (let i = 0; i < 16; i++) out[b * 16 + i] = block[i]! ^ previous[i]!;
    previous = cipher.slice();
  }
  return out;
}
