/**
 * Explicit visibility upgrader
 * Adds explicit visibility to functions where it is omitted.
 *
 * Solidity 0.5+ rules:
 * - Fallback functions (anonymous functions): `external` is required (`public` is not allowed)
 * - Other functions: default to `public`
 *
 * Note: In 0.4.x ASTs, fallback functions may have `kind` set to `undefined` or `null`
 */
import {
    FunctionDefinition,
    ASTNode,
    ASTContext,
    ContractDefinition,
    ContractKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class ExplicitVisibilityUpgrader extends BaseASTUpgrader<FunctionDefinition> {
    readonly name = 'ExplicitVisibilityUpgrader';
    readonly description = 'Set appropriate visibility on functions with omitted visibility (fallback -> external, others -> public)';

    isSupportedNode(node: ASTNode): node is FunctionDefinition {
        return node instanceof FunctionDefinition;
    }

    process(node: FunctionDefinition, context: ASTContext): void {
        // Fallback detection:
        // - kind === 'fallback'
        // - or the name is empty and kind is not constructor/receive (0.4.x compatibility)
        const isFallback = node.kind === 'fallback' || 
                          (node.name === '' && node.kind !== 'constructor' && node.kind !== 'receive');
        
        // Fallback functions must be external in 0.5+.
        // Force them to external regardless of the current visibility.
        if (isFallback) {
            const oldVisibility = node.visibility || 'public';
            (node as any).visibility = 'external';
            console.log(`[APPLIED] ExplicitVisibilityUpgrader: set fallback function visibility to external`);
            return;
        }
        
        // Determine whether the function is declared inside an interface.
        const isInInterface = this.isInsideInterface(node);
        
        // Interface functions must be external in 0.5+.
        // Change public/default visibility to external.
        if (isInInterface) {
            if (node.visibility !== 'external') {
                const oldVisibility = node.visibility || 'public';
                (node as any).visibility = 'external';
                console.log(`[APPLIED] ExplicitVisibilityUpgrader: changed visibility of ${node.name || 'function'} inside an interface from ${oldVisibility} to external`);
            }
            return;
        }
    }

    /**
     * Determine whether the function is defined inside an interface.
     * Walk the parent chain and check for a ContractDefinition whose kind is Interface.
     * Prefer parent over vScope because vScope can throw when the AST context is unavailable.
     */
    private isInsideInterface(node: FunctionDefinition): boolean {
        // Check through the parent chain first.
        let current: ASTNode | undefined = node.parent;
        while (current) {
            if (current instanceof ContractDefinition) {
                return current.kind === ContractKind.Interface;
            }
            current = current.parent;
        }
        // If there is no parent, fall back to vScope.
        try {
            const scope = node.vScope;
            if (scope instanceof ContractDefinition) {
                return scope.kind === ContractKind.Interface;
            }
        } catch {
            // Ignore missing AST context.
        }
        return false;
    }
}
