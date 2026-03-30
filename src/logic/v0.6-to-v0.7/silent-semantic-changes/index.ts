/**
 * v0.6 → v0.7: Silent Semantic Changes
 * 
 * Behavior changes that the compiler may not warn about.
 * 
 * Changes:
 * - Exponentiation that mixes literals and non-literals (for example, `2 ** x`) is always evaluated as `uint256` or `int256`
 *   Previously it was evaluated using the exponent side's type, which could be misleading
 * - The same applies to shift operations that mix literals and non-literals (for example, `1 << x`)
 */

export { ExponentiationShiftTypeUpgrader } from './exponentiation-shift-type';
