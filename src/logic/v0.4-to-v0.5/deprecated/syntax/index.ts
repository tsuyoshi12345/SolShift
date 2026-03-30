/**
 * Deprecated syntax features.
 * 
 * Syntax that became invalid in Solidity 0.5.
 */

// constant on functions is no longer allowed (constant -> view)
export { ConstantToViewUpgrader } from './constant-to-view';

// Arithmetic expressions are no longer allowed in boolean contexts.
export { ArithmeticToBoolUpgrader } from './arithmetic-to-bool';

// The unary + operator is no longer allowed.
export { UnaryPlusUpgrader } from './unary-plus';

// Literals can no longer be used in abi.encodePacked without an explicit cast first.
export { AbiEncodeLiteralUpgrader } from './abi-encode-literal';

// Empty return statements are no longer allowed in functions with return values.
export { EmptyReturnUpgrader } from './empty-return';

// Modifiers are no longer allowed on functions without an implementation.
export { ModifierOnAbstractUpgrader } from './modifier-on-abstract';

// Function types with named parameters or named return values are no longer allowed.
export { NamedFunctionTypeUpgrader } from './named-function-type';

// Variable declarations as a single non-block if/while/for body statement are no longer allowed.
export { SingleStatementVarDeclUpgrader } from './single-statement-var-decl';

// Collisions with newly reserved keywords.
export { ReservedKeywordUpgrader } from './reserved-keyword';
