/**
 * v0.6 → v0.7: Syntax Changes
 * 
 * Breaking changes at the syntax level.
 * 
 * Changes:
 * 1. gas/value syntax changes:
 *    - Old: `x.f.gas(10000).value(2 ether)(arg1, arg2)`
 *    - New: `x.f{gas: 10000, value: 2 ether}(arg1, arg2)`
 *
 * Implemented:
 * - GasValueSyntaxUpgrader: converts `.gas()/.value()` to `{}` syntax
 * - NowDeprecationUpgrader: `now` → `block.timestamp`
 * - NatSpecCommentUpgrader: `///` → `//`, `/**` → `/*`
 * 
 * 2. `now` deprecation:
 *    - Old: `now`
 *    - New: `block.timestamp` (recommended)
 *    Note: deprecated in 0.7.0, removed in 0.8.0
 * 
 * 3. NatSpec comment restrictions:
 *    - Allowed only on public state variables
 *    - Not allowed on local/internal variables
 * 
 * 4. `gwei` becomes a reserved keyword:
 *    - Old: usable as a variable name
 *    - New: cannot be used as an identifier (only as a unit like `2 gwei`)
 * 
 * 5. String literal restrictions:
 *    - Printable ASCII characters only
 *    - Escape sequences: `\xff` (hex), `\u20ac` (Unicode)
 * 
 * 6. Unicode string literals introduced:
 *    - `unicode"Hello 😃"` form
 * 
 * 7. State mutability inheritance restrictions:
 *    - Default → can be overridden by `pure`/`view`
 *    - `view` → can be overridden by `pure`
 *    - Public state variables are `view` (`pure` if constant)
 */

// Implemented upgraders
export { GasValueSyntaxUpgrader } from './gas-value-syntax';
export { NowDeprecationUpgrader } from './now-deprecation';
export { NatSpecCommentUpgrader, convertNatSpecComments } from './natspec-comment';
export { GweiKeywordUpgrader } from './gwei-keyword';
export { UnicodeStringLiteralUpgrader, convertStringLiterals } from './unicode-string-literal';
export { StateMutabilityInheritanceUpgrader, MutabilityLevel, checkMutabilityOverride } from './state-mutability-inheritance';
