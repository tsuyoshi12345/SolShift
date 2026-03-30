/**
 * v0.6 → v0.7 Non-Breaking Enhancements
 * 
 * This folder contains transformation logic for features introduced in Solidity 0.6.5
 * that are not part of the breaking changes.
 * 
 * These upgraders are not enabled by default.
 * To use them, specify them explicitly with the `--upgraders` option.
 * 
 * Example: `--upgraders=immutable`
 * 
 * Included upgraders:
 * - ImmutableUpgrader: Converts constant state variables to `immutable` or `constant` as appropriate (new in Solidity 0.6.5)
 */

export { ImmutableUpgrader, isCompileTimeConstant, shouldBeImmutable } from './immutable';
