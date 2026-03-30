/**
 * Constructor upgrader
 * Converts legacy constructor syntax, where the function name matches the contract name,
 * into the modern constructor form.
 *
 * Supported patterns:
 *   1. function ContractName(...) → constructor(...)
 *      old-style constructor (function name == contract name)
 *
 *   2. function constructor(...) → constructor(...)
 *      This covers code written before the `constructor` keyword was introduced in Solidity 0.4.22+,
 *      where "constructor" was used as a function name.
 *      In Solidity 0.5, `constructor` became a reserved word, so
 *      `function constructor(...)` is a parse error.
 *      Convert it unless kind is already 'constructor'.
 */
import {
    ContractDefinition,
    FunctionDefinition,
    ASTNode,
    ASTContext
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class ConstructorUpgrader extends BaseASTUpgrader<FunctionDefinition> {
    readonly name = 'ConstructorUpgrader';
    readonly description = 'Convert old-style constructors to constructor syntax';

    isSupportedNode(node: ASTNode): node is FunctionDefinition {
        return node instanceof FunctionDefinition;
    }

    process(node: FunctionDefinition, context: ASTContext): void {
        // Skip nodes that are already in the correct constructor form
        // (kind='constructor' and an empty name).
        // Note: solc-typed-ast automatically sets kind='constructor' for
        // old-style constructors with isConstructor=true, but leaves the name unchanged,
        // so name='' must also be checked.
        if (node.kind === 'constructor' && node.name === '') {
            return;
        }

        const contracts = Array.from(context.nodes).filter(
            (n): n is ContractDefinition => n instanceof ContractDefinition
        );

        let contractName: string | null = null;
        for (const contract of contracts) {
            const functions = contract.vFunctions || [];
            if (functions.includes(node)) {
                contractName = contract.name;
                break;
            }
        }

        // Pattern 1: old-style constructor
        // (function name == contract name, or the isConstructor flag is set).
        // solc 0.4 sets isConstructor=true, and solc-typed-ast changes kind to
        // 'constructor', but leaves the contract name in place, which ASTWriter
        // cannot emit correctly.
        if (contractName && (node.name === contractName || (node as any).isConstructor)) {
            const origName = node.name;
            (node as any).kind = 'constructor';
            (node as any).name = '';
            (node as any).isConstructor = true;
            (node as any).visibility = 'public';
            
            console.log(`[APPLIED] ConstructorUpgrader: function ${origName}() → constructor()`);
            return;
        }

        // Pattern 2: function constructor(...)
        // In Solidity 0.5, constructor became a reserved word, so this form is invalid.
        if (node.name === 'constructor') {
            (node as any).kind = 'constructor';
            (node as any).name = '';
            (node as any).isConstructor = true;
            (node as any).visibility = 'public';

            console.log(
                `[APPLIED] ConstructorUpgrader: function constructor() → constructor() ` +
                `(${contractName || 'unknown'}, handling reserved word "constructor")`
            );
        }
    }
}

// Alias kept for backward compatibility.
export const SolidityVersionUpgrader = ConstructorUpgrader;
