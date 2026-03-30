/**
 * v0.6 → v0.7: Declarations
 * 
 * Breaking changes related to declarations.
 * 
 * Changes:
 * 1. The `var` keyword becomes a parser error:
 *    - Old: Type error after parsing, with a suggestion for the correct type
 *    - New: Parser error (syntax error)
 *    
 *    Note: `var` was deprecated in 0.5.0 and fully removed in 0.7.0.
 *    
 *    In this system, it was already handled by the `varToExplicitType` upgrader
 *    in v0.4 → v0.5, so no additional handling is needed for 0.7.x.
 *    
 *    Example:
 *    ```solidity
 *    // 0.4.x
 *    var x = 5;
 *    
 *    // 0.5.x - type error with suggestion
 *    // 0.7.x - parser error
 *    
 *    // Correct form
 *    uint256 x = 5;
 *    ```
 */

// Reserved for future implementations.
export {};
