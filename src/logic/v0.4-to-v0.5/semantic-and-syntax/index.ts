/**
 * semantic-and-syntax/ - Upgraders for semantic and syntax changes
 *
 * Upgraders that handle Solidity 0.5.0 breaking changes affecting both syntax and semantics.
 *
 * Included upgraders:
 * - SingleBytesArgumentUpgrader: handles argument changes for low-level calls and hash functions
 *   - .call(), .delegatecall(), and .staticcall() now accept only a single bytes argument
 *   - keccak256(), sha256(), and ripemd160() now accept only a single bytes argument
 * - C99ScopeRulesUpgrader: handles C99-style scope rules
 *   - Variables can only be used after they are declared (hoisting removed)
 *   - Variables can only be used within the same scope or a nested scope
 *
 * Implemented elsewhere (reference only):
 * - LowLevelCallTupleUpgrader: handles low-level call return-value tuple changes
 *   - bool success -> (bool success, bytes memory data)
 *   - Implementation: explicit-requirements/lowlevel-call-tuple.ts
 *
 * This change is:
 * - Syntactic: the shape of function-call arguments changes
 * - Semantic: padding and concatenation of arguments become explicit
 */

export { SingleBytesArgumentUpgrader } from './single-bytes-argument';
export { C99ScopeRulesUpgrader } from './c99-scope-rules';

// Reference only; the implementation lives in the explicit-requirements folder.
// Low-level call return value change: bool -> (bool, bytes memory)
export { LowLevelCallTupleUpgrader } from './lowlevel-call-tuple';
