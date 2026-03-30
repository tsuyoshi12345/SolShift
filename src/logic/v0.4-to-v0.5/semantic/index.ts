/**
 * semantic/ - Upgraders for semantic changes
 *
 * Upgraders that handle semantic breaking changes in Solidity 0.5.0.
 * These address cases where the syntax stays the same but behavior changes.
 *
 * Included upgraders:
 * - SignedShiftToDivisionUpgrader: converts signed right shifts to division
 * - DoWhileContinueUpgrader: handles changed continue behavior inside do...while
 * - CallPaddingUpgrader: handles argument-padding changes for .call/.delegatecall/.staticcall
 * - CallToStaticcallUpgrader: converts .call() in view/pure functions to .staticcall()
 * - AbiEncoderPaddingUpgrader: (disabled) merged into single-bytes-argument.ts
 */

export { SignedShiftToDivisionUpgrader } from './signed-shift-to-division';
export { DoWhileContinueUpgrader } from './do-while-continue';
export { CallPaddingUpgrader } from './call-padding';
export { CallToStaticcallUpgrader } from './call-to-staticcall';
// export { AbiEncoderPaddingUpgrader } from './abi-encoder-padding';  // Merged into single-bytes-argument.ts
export { CallGasToOptionsUpgrader } from './call-gas-to-options';
