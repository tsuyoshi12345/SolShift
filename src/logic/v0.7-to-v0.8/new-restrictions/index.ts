/**
 * v0.7 → v0.8 New Restrictions
 * 
 * Upgraders for new restrictions introduced in Solidity 0.8.0
 * 
 * Main changes:
 * - Built-in arithmetic overflow checks (SafeMath no longer needed)
 * - ABIEncoderV2 enabled by default
 * - Stricter restrictions on explicit literal conversions
 * - Stricter restrictions on explicit type conversions
 * - Conversions to address always return a non-payable address
 * 
 * Note: `now` keyword conversion is handled by the v0.6→v0.7 NowDeprecationUpgrader
 * Note: immutable migration was moved to the non-breaking-enhancements/ folder
 */

// New restrictions planned for implementation
export * from './literal-conversion';
export * from './explicit-conversion';
export * from './address-payable-conversion';
export { AddressLiteralToPayableUpgrader } from './address-literal-to-payable';
export { ChainidViewUpgrader } from './chainid-view';
export { UnaryNegationUintUpgrader } from './unary-negation-uint';
export {
    AbiEncoderV2RemovalUpgrader,
    hasAbiEncoderV2Pragma,
    findAbiEncoderV2Pragmas,
    removeAbiEncoderV2Pragmas,
} from './abi-encoder-v2-removal';

