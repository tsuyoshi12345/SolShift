/**
 * Deprecated conversion-related features
 *
 * Literal conversions disallowed in Solidity 0.5.
 */

// Decimal literal to bytesXX conversions
// Hex literal to differently sized bytesXX conversions
export { LiteralToBytesUpgrader } from './literal-to-bytes';

// Fix implicit address(bytes20) conversions from 0x0/0 literals to address(0)
export { AddressLiteralZeroUpgrader } from './address-literal-zero';
