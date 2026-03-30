/**
 * Fallback function upgrader
 * 
 * Solidity 0.6.0 changed the fallback function model:
 * - 0.4.x-0.5.x: function() external payable { ... } (single fallback)
 * - 0.6.0+: receive() external payable { ... } (ETH reception only)
 *           fallback() external [payable] { ... } (calls carrying data)
 * 
 * Transformation rules:
 * 1. Empty fallback function → receive() only
 * 2. Fallback that does not use msg.data → receive() only, preserving logic
 * 3. Fallback that uses msg.data → convert to fallback()
 *    and warn that receive() may still need to be added manually
 * 
 * Examples:
 *   function() external payable { }
 *   → receive() external payable { }
 * 
 *   function() external payable { balances[msg.sender] += msg.value; }
 *   → receive() external payable { balances[msg.sender] += msg.value; }
 * 
 *   function() external payable { doSomething(msg.data); }
 *   → fallback() external payable { doSomething(msg.data); }
 *     // Uses msg.data, so it becomes fallback().
 *     // Add receive() too if the contract must accept plain ETH transfers.
 */
import {
    FunctionDefinition,
    ASTNode,
    ASTContext,
    ContractDefinition,
    MemberAccess,
    Identifier,
    FunctionVisibility,
    FunctionStateMutability
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Check whether an AST node references msg.data by scanning all nodes.
 */
function usesMsgData(node: ASTNode, context: ASTContext): boolean {
    // Scan every node in the context to find msg.data.
    for (const n of context.nodes) {
        if (n instanceof MemberAccess && n.memberName === 'data') {
            const expr = n.vExpression;
            if (expr instanceof Identifier && expr.name === 'msg') {
                // Check whether this MemberAccess is a descendant of the target node.
                if (isDescendantOf(n, node)) {
                    return true;
                }
            }
        }
    }
    return false;
}

/**
 * Check whether child is a descendant of parent.
 */
function isDescendantOf(child: ASTNode, parent: ASTNode): boolean {
    let current: ASTNode | undefined = child;
    while (current) {
        if (current === parent) {
            return true;
        }
        current = current.parent;
    }
    return false;
}

/**
 * Determine whether a FunctionDefinition is a fallback function.
 * - name is empty
 * - kind is 'fallback' or unset (legacy form)
 * - not a constructor
 */
function isFallbackFunction(node: FunctionDefinition): boolean {
    const kind = (node as any).kind;
    
    // New-style fallback entries.
    if (kind === 'fallback' || kind === 'receive') {
        return true;
    }
    
    // Legacy-style fallback with an empty name.
    if (node.name === '' && kind !== 'constructor') {
        return true;
    }
    
    return false;
}

/**
 * Convert a fallback function to receive().
 * Set visibility to external, and force receive() to be payable as required
 * in Solidity 0.6+.
 */
function convertToReceive(node: FunctionDefinition): void {
    (node as any).kind = 'receive';
    (node as any).name = '';
    node.visibility = FunctionVisibility.External;
    // In Solidity 0.6+, receive() must always be payable.
    node.stateMutability = FunctionStateMutability.Payable;
}

/**
 * Convert a legacy fallback function to fallback().
 * Set visibility to external and preserve the original payable behavior.
 */
function convertToFallback(node: FunctionDefinition): void {
    (node as any).kind = 'fallback';
    (node as any).name = '';
    node.visibility = FunctionVisibility.External;
    // Keep the original payable setting if present.
}

export class FallbackUpgrader extends BaseASTUpgrader<FunctionDefinition> {
    readonly name = 'FallbackUpgrader';
    readonly description = 'Split function() payable into receive() and fallback()';

    isSupportedNode(node: ASTNode): node is FunctionDefinition {
        return node instanceof FunctionDefinition;
    }

    process(node: FunctionDefinition, context: ASTContext): void {
        // Skip non-fallback functions.
        if (!isFallbackFunction(node)) {
            return;
        }
        
        // Skip functions that are already receive().
        // Do not skip fallback(), because it is re-evaluated based on msg.data usage.
        const kind = (node as any).kind;
        if (kind === 'receive') {
            return;
        }
        
        // Get the parent contract.
        const contract = node.vScope;
        if (!(contract instanceof ContractDefinition)) {
            return;
        }
        
        // Check whether the body uses msg.data.
        const body = node.vBody;
        const hasMsgData = body ? usesMsgData(body, context) : false;
        
        if (hasMsgData) {
            // If msg.data is used, convert to fallback().
            // Add receive() manually if plain ETH reception is still required.
            convertToFallback(node);
            console.log(`[APPLIED] FallbackUpgrader: converted function() to fallback() because it uses msg.data`);
        } else {
            // If msg.data is not used, convert to receive().
            convertToReceive(node);
            console.log(`[APPLIED] FallbackUpgrader: converted function() to receive()`);
        }
    }
}
