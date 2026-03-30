/**
 * address-literal-to-payable.ts (AST Node Structure Change Version)
 * 
 * Solidity 0.8 New Restriction: address literals become address (non-payable)
 * 
 * In this version, the AST node structure is analyzed rather than the source code
 * to detect conversion targets, and the AST node structure is modified so ASTWriter
 * can generate the correct source code.
 * 
 * Breaking Change (0.8.0):
 * - Before 0.8: address literals (0x...) could be implicitly converted to address payable
 * - Since 0.8: address literals are address (non-payable), and explicit payable() conversion is required
 * 
 * Conversion targets (convert only when needed):
 * 1. Variable declarations of type address payable where the initializer is a direct literal
 * 2. Assignments to variables of type address payable where the right-hand side is a direct literal
 * 
 * Examples:
 * - address payable public x = 0xf846f84841b3242Ccdeac8c43C9cF73Bd781baA7;
 *   → address payable public x = payable(0xf846f84841b3242Ccdeac8c43C9cF73Bd781baA7);
 * 
 * - owner = 0x1234567890123456789012345678901234567890;
 *   → owner = payable(0x1234567890123456789012345678901234567890);
 *   (only when owner has type address payable)
 * 
 * Note:
 * - The address(LITERAL) form is handled by AddressPayableConversionUpgrader
 * - This upgrader only targets direct literal assignments
 * - Apply the conversion only when needed (in contexts expecting address payable)
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    VariableDeclaration,
    Assignment,
    Literal,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';
import { wrapExpressionWithPayable, isAlreadyWrappedWithPayable } from '../../helpers/payable-wrap';

interface ConversionTarget {
    node: Literal;
    reason: string;
}

/**
 * Upgrader that wraps address literals with payable()
 * Applies the conversion only in contexts where address payable is expected (AST node change version)
 */
export class AddressLiteralToPayableUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'addressLiteralToPayable';
    readonly description = 'Wrap address literals with payable() when assigned to address payable variables (AST Node Change)';

    private convertedCount: number = 0;

    /**
     * Process only SourceUnit
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Check whether the literal is an address literal (AST structure only)
     * - 40-digit hexadecimal literal (0x...)
     * - or a numeric literal
     */
    private isAddressLiteral(literal: Literal): boolean {
        if (literal.kind !== 'number') return false;
        
        const value = literal.value;
        // 40-digit hexadecimal literal (Ethereum address)
        if (/^0x[0-9a-fA-F]{40}$/i.test(value)) {
            return true;
        }
        // Other hexadecimal literals (40 digits or fewer, potentially used as addresses)
        if (/^0x[0-9a-fA-F]+$/i.test(value)) {
            return true;
        }
        return false;
    }

    /**
     * Check whether typeString includes address payable
     */
    private isAddressPayableType(typeString: string): boolean {
        if (!typeString) return false;
        return typeString.includes('address payable');
    }

    /**
     * Collect variable declarations whose initializer is an address literal (AST structure only)
     * Apply the conversion only to variables of type address payable
     */
    private collectVariableDeclarations(sourceUnit: SourceUnit): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        for (const varDecl of sourceUnit.getChildrenByType(VariableDeclaration, true)) {
            const typeString = (varDecl as any).typeString || '';
            
            // Skip unless the variable is address payable (convert only when needed)
            if (!this.isAddressPayableType(typeString)) {
                continue;
            }

            const initValue = varDecl.vValue;
            if (!initValue) continue;

            if (initValue.type !== 'Literal') continue;

            const literal = initValue as Literal;
            if (!this.isAddressLiteral(literal)) continue;

            // Check whether it is already wrapped with payable()
            if (isAlreadyWrappedWithPayable(literal as Expression)) {
                continue;
            }

            targets.push({ 
                node: literal, 
                reason: `assignment of ${literal.value} to an address payable variable declaration`
            });
        }

        return targets;
    }

    /**
     * Collect assignments whose right-hand side is an address literal (AST structure only)
     * Apply the conversion only when the left-hand side has type address payable
     */
    private collectAssignments(sourceUnit: SourceUnit): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        for (const assignment of sourceUnit.getChildrenByType(Assignment, true)) {
            // Check whether the left-hand side has type address payable (convert only when needed)
            const lhsTypeString = (assignment.vLeftHandSide as any)?.typeString || '';
            if (!this.isAddressPayableType(lhsTypeString)) {
                continue;
            }

            const rhs = assignment.vRightHandSide;
            if (!rhs) continue;

            if (rhs.type !== 'Literal') continue;

            const literal = rhs as Literal;
            if (!this.isAddressLiteral(literal)) continue;

            // Check whether it is already wrapped with payable()
            if (isAlreadyWrappedWithPayable(literal as Expression)) {
                continue;
            }

            targets.push({ 
                node: literal, 
                reason: `assignment of ${literal.value} to address payable`
            });
        }

        return targets;
    }

    /**
        * Remove duplicates (do not process the same node twice)
     */
    private deduplicateTargets(targets: ConversionTarget[]): ConversionTarget[] {
        const seen = new Set<number>();
        return targets.filter(t => {
            const id = t.node.id;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        });
    }

    /**
     * Main processing
     */
    process(node: SourceUnit, context: ASTContext): void {
        this.convertedCount = 0;

        // Collect conversion targets (only when needed)
        const varDeclTargets = this.collectVariableDeclarations(node);
        const assignmentTargets = this.collectAssignments(node);
        const allTargets = [...varDeclTargets, ...assignmentTargets];
        const uniqueTargets = this.deduplicateTargets(allTargets);

        if (uniqueTargets.length === 0) {
            console.log('[AddressLiteralToPayable] No address literals need wrapping');
            return;
        }

        console.log(`[AddressLiteralToPayable] Found ${uniqueTargets.length} address literal(s) to wrap`);
        console.log(`  - Variable declarations: ${varDeclTargets.length}`);
        console.log(`  - Assignments: ${assignmentTargets.length}`);

        // Modify the AST node structure
        for (const target of uniqueTargets) {
            const success = wrapExpressionWithPayable(target.node as Expression, context);
            if (success) {
                this.convertedCount++;
                console.log(`  [APPLIED] ${target.reason}`);
            } else {
                console.warn(`  [FAILED] ${target.reason}`);
            }
        }

        console.log(`[AddressLiteralToPayable] Wrapped ${this.convertedCount}/${uniqueTargets.length} with payable() successfully`);
    }
}
