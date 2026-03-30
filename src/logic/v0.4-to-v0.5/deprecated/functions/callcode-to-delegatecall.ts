/**
 * callcode() → delegatecall() upgrader
 *
 * `callcode` was removed in Solidity 0.5 and later.
 * This upgrader replaces it with `delegatecall`.
 *
 * Note: callcode inside inline assembly is left unchanged.
 *
 * Example conversions:
 *   addr.callcode(data)  → addr.delegatecall(data)
 *   addr.callcode.value(v)(data)  → addr.delegatecall(data)  (value cannot be used)
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *   - The low-level functions call, delegatecall, staticcall are now returning (bool, bytes memory)
 *     instead of bool. Use assembly for low-level calls to avoid extra gas cost.
 *   - callcode was removed (in favor of delegatecall).
 */
import {
    ASTContext,
    ASTNode,
    MemberAccess,
    InlineAssembly
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class CallcodeToDelegatecallUpgrader extends BaseASTUpgrader<MemberAccess> {
    readonly name = 'CallcodeToDelegatecallUpgrader';
    readonly description = 'Replace callcode() with delegatecall()';

    isSupportedNode(node: ASTNode): node is MemberAccess {
        return node instanceof MemberAccess;
    }

    process(node: MemberAccess, _context: ASTContext): void {
        // Check whether this is access to callcode.
        if (node.memberName !== 'callcode') {
            return;
        }

        // Skip occurrences inside inline assembly.
        if (this.isInsideInlineAssembly(node)) {
            return;
        }

        // Rename callcode to delegatecall.
        node.memberName = 'delegatecall';

        // Update the type metadata as well.
        this.updateTypeStrings(node);

        console.log(`[APPLIED] CallcodeToDelegatecallUpgrader: callcode() → delegatecall()`);
    }

    /**
        * Check whether a node is inside inline assembly.
     */
    private isInsideInlineAssembly(node: ASTNode): boolean {
        let current: ASTNode | undefined = node.parent;
        while (current) {
            if (current instanceof InlineAssembly) {
                return true;
            }
            current = current.parent;
        }
        return false;
    }

    /**
     * Update type metadata from callcode to delegatecall.
     */
    private updateTypeStrings(node: MemberAccess): void {
        // Update typeString.
        const currentType = (node as any).typeString;
        if (typeof currentType === 'string') {
            (node as any).typeString = currentType.replace(/callcode/g, 'delegatecall');
        }

        // Update typeDescriptions.
        const typeDesc = (node as any).typeDescriptions;
        if (typeDesc) {
            if (typeof typeDesc.typeString === 'string') {
                typeDesc.typeString = typeDesc.typeString.replace(/callcode/g, 'delegatecall');
            }
            if (typeof typeDesc.typeIdentifier === 'string') {
                typeDesc.typeIdentifier = typeDesc.typeIdentifier.replace(/callcode/g, 'delegatecall');
            }
        }
    }
}
