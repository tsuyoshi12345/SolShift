/**
 * Address checksum upgrader
 *
 * Solidity 0.5.0 change:
 *   Type Checker: Warn about invalid checksum for addresses and deduce type from valid ones.
 *
 * Background:
 *   In Solidity 0.4.x, checksums on address literals were not validated.
 *   Fully lowercase addresses (for example, 0xabcdef...) compiled without issue.
 *
 *   Starting with Solidity 0.5.0, EIP-55 checksum validation is applied to
 *   address literals. Address literals with invalid checksums become
 *   compile errors with SyntaxError
 *   ("This looks like an address but has an invalid checksum").
 *
 * Target patterns:
 *   - 40-digit hexadecimal literals starting with 0x that mix uppercase and
 *     lowercase characters but do not conform to EIP-55
 *   - Fully lowercase address literals (0xabcdef...)
 *
 * Example conversions:
 *   0xc6645d6c197f2d634822f08da5809065bad03785
 *   → 0xc6645d6c197F2D634822f08da5809065Bad03785
 *
 *   0xdac17f958d2ee523a2206206994597c13d831ec7
 *   → 0xdAC17F958D2ee523a2206206994597C13D831ec7
 *
 * EIP-55 algorithm:
 *   1. Convert the address to lowercase (excluding 0x)
 *   2. Compute the Keccak-256 hash of the lowercase address string
 *   3. Uppercase each corresponding address character whose hash nibble is 8 or greater
 *
 * @see https://eips.ethereum.org/EIPS/eip-55
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 * @see https://github.com/ethereum/solidity/blob/develop/Changelog.md (0.5.0)
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Determine whether a value is an address literal (0x + 40 hex digits).
 */
function isAddressLiteral(value: string): boolean {
    if (!value) return false;
    return /^0x[0-9a-fA-F]{40}$/.test(value);
}

// =============================================================================
// Keccak-256 implementation
//
// Note: Node.js crypto.createHash('sha3-256') implements NIST SHA-3,
// which differs from the Keccak-256 variant used by Ethereum.
// EIP-55 requires Keccak-256, so it is implemented here.
// =============================================================================

/** Keccak-256 round constants (RC) */
const KECCAK_RC = [
    0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
    0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
    0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
    0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
    0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
    0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

/** Keccak-256 rotation offsets */
const KECCAK_ROTATIONS = [
    [0, 36, 3, 41, 18],
    [1, 44, 10, 45, 2],
    [62, 6, 43, 15, 61],
    [28, 55, 25, 21, 56],
    [27, 20, 39, 8, 14],
];

/** Rotate a 64-bit word to the left. */
function rotl64(x: bigint, n: number): bigint {
    const mask = 0xFFFFFFFFFFFFFFFFn;
    return ((x << BigInt(n)) | (x >> BigInt(64 - n))) & mask;
}

/** Keccak-f[1600] permutation. */
function keccakF1600(state: bigint[]): void {
    const mask = 0xFFFFFFFFFFFFFFFFn;

    for (let round = 0; round < 24; round++) {
        // θ (theta)
        const C = new Array(5);
        for (let x = 0; x < 5; x++) {
            C[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
        }
        const D = new Array(5);
        for (let x = 0; x < 5; x++) {
            D[x] = (C[(x + 4) % 5] ^ rotl64(C[(x + 1) % 5], 1)) & mask;
        }
        for (let x = 0; x < 5; x++) {
            for (let y = 0; y < 5; y++) {
                state[x + 5 * y] = (state[x + 5 * y] ^ D[x]) & mask;
            }
        }

        // ρ (rho) and π (pi)
        const B = new Array(25).fill(0n);
        for (let x = 0; x < 5; x++) {
            for (let y = 0; y < 5; y++) {
                B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(state[x + 5 * y], KECCAK_ROTATIONS[x][y]);
            }
        }

        // χ (chi)
        for (let x = 0; x < 5; x++) {
            for (let y = 0; y < 5; y++) {
                const notB = B[((x + 1) % 5) + 5 * y] ^ mask; // BigInt equivalent of ~B
                state[x + 5 * y] = (B[x + 5 * y] ^ (notB & B[((x + 2) % 5) + 5 * y])) & mask;
            }
        }

        // ι (iota)
        state[0] = (state[0] ^ KECCAK_RC[round]) & mask;
    }
}

/**
 * Compute a Keccak-256 hash.
 * @param input - Input byte array
 * @returns 32-byte hash as a hexadecimal string
 */
function keccak256(input: Uint8Array): string {
    const rate = 136; // Keccak-256 rate = 1088 bits = 136 bytes
    const capacity = 64; // capacity = 512 bits = 64 bytes

    // Padding (Keccak padding: 0x01...0x80)
    const blockSize = rate;
    const padLen = blockSize - (input.length % blockSize);
    const padded = new Uint8Array(input.length + padLen);
    padded.set(input);

    // Keccak padding (use 0x01 instead of SHA-3's 0x06)
    padded[input.length] = 0x01;
    padded[padded.length - 1] |= 0x80;

    // Initialize the state (25 x 64-bit = 1600 bits)
    const state = new Array(25).fill(0n);

    // Absorb phase
    for (let offset = 0; offset < padded.length; offset += blockSize) {
        for (let i = 0; i < blockSize / 8; i++) {
            let lane = 0n;
            for (let j = 0; j < 8; j++) {
                lane |= BigInt(padded[offset + i * 8 + j]) << BigInt(j * 8);
            }
            state[i] ^= lane;
        }
        keccakF1600(state);
    }

    // Squeeze phase (256 bits = 32 bytes)
    let hash = '';
    for (let i = 0; i < 4; i++) { // 4 lanes * 8 bytes = 32 bytes
        const lane = state[i];
        for (let j = 0; j < 8; j++) {
            const byte = Number((lane >> BigInt(j * 8)) & 0xFFn);
            hash += byte.toString(16).padStart(2, '0');
        }
    }

    return hash;
}

/**
 * Convert a string to UTF-8 bytes.
 */
function stringToBytes(str: string): Uint8Array {
    return new TextEncoder().encode(str);
}

/**
 * Convert an address to EIP-55 checksum format.
 *
 * @param address - 42-character address string with 0x prefix
 * @returns Address string in EIP-55 checksum format
 * @see https://eips.ethereum.org/EIPS/eip-55
 */
export function toChecksumAddress(address: string): string {
    // Remove "0x" and convert to lowercase.
    const addr = address.toLowerCase().replace('0x', '');

    // Compute the Keccak-256 hash.
    const hash = keccak256(stringToBytes(addr));

    let checksumAddress = '0x';
    for (let i = 0; i < addr.length; i++) {
        // Uppercase if the i-th hash nibble is 8 or greater; otherwise keep lowercase.
        if (parseInt(hash[i], 16) >= 8) {
            checksumAddress += addr[i].toUpperCase();
        } else {
            checksumAddress += addr[i];
        }
    }

    return checksumAddress;
}

/**
 * Check whether an address already has a valid EIP-55 checksum.
 */
function hasValidChecksum(address: string): boolean {
    // All-lowercase or all-uppercase addresses do not carry a checksum.
    const hex = address.replace('0x', '');
    const isAllLower = hex === hex.toLowerCase();
    const isAllUpper = hex === hex.toUpperCase();

    if (isAllLower || isAllUpper) {
        // No checksum present (all lowercase or all uppercase), so one must be added.
        return false;
    }

    // Mixed-case addresses must be checked for EIP-55 compliance.
    const checksummed = toChecksumAddress(address);
    return address === checksummed;
}

/**
 * Collect all Literal nodes from an AST tree.
 */
function collectLiterals(node: ASTNode): Literal[] {
    const literals: Literal[] = [];

    const traverse = (n: ASTNode) => {
        if (n instanceof Literal) {
            literals.push(n);
        }
        for (const child of n.children) {
            if (child) {
                traverse(child);
            }
        }
    };

    traverse(node);
    return literals;
}

export class AddressChecksumUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'AddressChecksumUpgrader';
    readonly description = 'Normalize address literals to EIP-55 checksum format';

    /**
     * Supports SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Convert all address literals in the SourceUnit to EIP-55 checksum format.
     */
    process(sourceUnit: SourceUnit, _context: ASTContext): void {
        const literals = collectLiterals(sourceUnit);
        let convertedCount = 0;

        for (const literal of literals) {
            if (this.processLiteral(literal)) {
                convertedCount++;
            }
        }

        if (convertedCount > 0) {
            console.log(
                `[APPLIED] AddressChecksumUpgrader: Normalized address literals to EIP-55 checksum format (${convertedCount})`
            );
        }
    }

    /**
     * Process an individual Literal node.
     * @returns true if a conversion was applied
     */
    private processLiteral(literal: Literal): boolean {
        // Number literals only.
        if (literal.kind !== LiteralKind.Number) {
            return false;
        }

        const value = literal.value;

        // Check whether this is an address literal (0x + 40 hex digits).
        if (!isAddressLiteral(value)) {
            return false;
        }

        // Skip literals that already have a valid checksum.
        if (hasValidChecksum(value)) {
            return false;
        }

        // Convert to EIP-55 checksum format.
        const checksummed = toChecksumAddress(value);
        literal.value = checksummed;

        // Update hexValue as well if present.
        // Some AST formats also store the value in hexValue.
        if ((literal as any).hexValue && typeof (literal as any).hexValue === 'string') {
            const hexVal = (literal as any).hexValue;
            if (isAddressLiteral('0x' + hexVal)) {
                (literal as any).hexValue = checksummed.replace('0x', '');
            }
        }

        return true;
    }
}
