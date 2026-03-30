/**
 * NamedFunctionTypeUpgrader - remove named parameters from function types
 * 
 * Solidity 0.5 no longer allows named parameters or named return values in
 * function type definitions. This upgrader removes the variable names and
 * keeps only the type information.
 * 
 * Breaking change excerpt:
 *   Function types with named return values are no longer allowed.
 * 
 * Before:
 *   function(uint x, bool flag) returns (uint result) myFunc;
 *   function(address owner) external callback;
 * 
 * After:
 *   function(uint, bool) returns (uint) myFunc;
 *   function(address) external callback;
 * 
 * Targets:
 * - vParameterTypes inside FunctionTypeName nodes
 * - vReturnParameterTypes inside FunctionTypeName nodes
 * 
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTContext,
    ASTNode,
    FunctionTypeName,
    VariableDeclaration
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class NamedFunctionTypeUpgrader extends BaseASTUpgrader<FunctionTypeName> {
    readonly name = 'NamedFunctionTypeUpgrader';
    readonly description = 'Remove named parameters from function type definitions and keep only types';

    isSupportedNode(node: ASTNode): node is FunctionTypeName {
        return node instanceof FunctionTypeName;
    }

    process(node: FunctionTypeName, _context: ASTContext): void {
        // Remove names from parameters.
        this.removeNamesFromParameters(node.vParameterTypes.vParameters);
        
        // Remove names from return parameters.
        this.removeNamesFromParameters(node.vReturnParameterTypes.vParameters);
        
        // Default undefined stateMutability to nonpayable so the AST writer
        // does not emit the literal string 'undefined'.
        if ((node as any).stateMutability === undefined || (node as any).stateMutability === null) {
            // Infer the mutability from the payable flag.
            const isPayable = (node as any).payable === true;
            (node as any).stateMutability = isPayable ? 'payable' : 'nonpayable';
        }
    }

    /**
     * Remove variable names from a parameter list.
     */
    private removeNamesFromParameters(parameters: VariableDeclaration[]): void {
        for (const param of parameters) {
            if (param.name && param.name.length > 0) {
                // Clear the variable name.
                (param as any).name = '';
            }
        }
    }
}
