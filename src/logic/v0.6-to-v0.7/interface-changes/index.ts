/**
 * v0.6 → v0.7: Interface Changes
 * 
 * Changes to compiler output format only (no code transformation required).
 * 
 * Changes:
 * 1. JSON AST: hex string literals are marked explicitly:
 *    - Marked with kind: "hexString"
 * 
 * 2. JSON AST: null members are removed:
 *    - Members whose value is null are omitted from JSON output
 * 
 * 3. NatSpec: constructor and function userdoc outputs are unified:
 *    - A consistent format is used
 * 
 * These are compiler output format changes,
 * so no Solidity source transformation is required.
 */

// Interface changes do not require code transformations.
export {};
