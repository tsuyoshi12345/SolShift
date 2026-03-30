/**
 * Uint/Bytes20 to Address Payable Conversion Upgrader (AST Node Structure Change Version)
 *
 * In Solidity 0.8, explicit conversion to address always returns address (non-payable).
 * Converting uint160 or bytes20 to address payable requires a two-step conversion.
 *
 * This version inspects only the AST node structure rather than source code
 * to detect conversion targets and adjusts the AST node structure so that ASTWriter
 * can generate the correct source code.
 *
 * Conversion examples:
 *   address(u)  → payable(address(u))   (when u is uint160/uint256)
 *   address(b)  → payable(address(b))   (when b is bytes20)
 *
 * Detection criteria:
 *   - FunctionCall (type conversion)
 *   - the expression is an ElementaryTypeNameExpression named "address"
 *   - the argument type is an integer type (uint160, uint256, etc.) or bytes20
 *   - not already wrapped with payable()
 *
 * Note:
 *   - address-to-address conversions such as address(addr) are excluded
 *   - Making address conversions from integer/bytes20 payable has no side effects, so these are transformed uniformly
 */

import {
    SourceUnit,
    FunctionCall,
    ASTNode,
    ASTContext,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';
import { wrapExpressionWithPayable, isAlreadyWrappedWithPayable } from '../../../helpers/payable-wrap';

/** Pattern for integer types */
const UINT_TYPE_PATTERN = /^uint\d*$/;
const INT_TYPE_PATTERN = /^int\d*$/;
/** Pattern for the bytes20 type */
const BYTES20_PATTERN = /^bytes20$/;

interface ConversionTarget {
    node: FunctionCall;
    reason: string;
}

export class UintToAddressPayableUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'uintToAddressPayable';
    readonly description = 'Wrap address(uint) and address(bytes20) with payable() for address payable conversion (AST Node Change)';

    private convertedCount: number = 0;

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Check whether the type is an integer type.
     */
    private isIntegerType(typeString: string): boolean {
        if (!typeString) return false;
        const normalized = typeString.trim();
        return UINT_TYPE_PATTERN.test(normalized) || INT_TYPE_PATTERN.test(normalized);
    }

    /**
     * Check whether the type is bytes20.
     */
    private isBytes20Type(typeString: string): boolean {
        if (!typeString) return false;
        const normalized = typeString.trim();
        return BYTES20_PATTERN.test(normalized);
    }

    /**
     * Check whether the type is convertible (integer or bytes20).
     */
    private isConvertibleType(typeString: string): boolean {
        return this.isIntegerType(typeString) || this.isBytes20Type(typeString);
    }

    /**
     * Check whether the FunctionCall matches address(uint) or address(bytes20) using AST structure only.
     */
    private isAddressUintConversion(funcCall: FunctionCall): boolean {
        // Check whether the expression is an ElementaryTypeNameExpression named "address".
        const expr = funcCall.vExpression;
        if (!expr) return false;

        // Check by type or typeString.
        const exprType = expr.type;
        if (exprType !== 'ElementaryTypeNameExpression') {
            return false;
        }

        // Check whether the name is address.
        const typeName = (expr as any).typeName;
        if (typeName) {
            const name = typeof typeName === 'string' ? typeName : typeName.name;
            if (name !== 'address') {
                return false;
            }
        } else {
            // Fall back to typeString.
            const typeString = (expr as any).typeString || '';
            if (!typeString.includes('address')) {
                return false;
            }
        }

        // Check that there is one argument and that it is an integer type or bytes20.
        const args = funcCall.vArguments;
        if (!args || args.length !== 1) {
            return false;
        }

        const arg = args[0];
        const argTypeString = (arg as any).typeString || '';
        
          // Check whether the argument is an integer type or bytes20.
        return this.isConvertibleType(argTypeString);
    }

    /**
      * Collect target address(uint) conversions using AST structure only.
      */
    private collectAddressUintConversions(sourceUnit: SourceUnit): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const functionCalls = sourceUnit.getChildrenByType(FunctionCall, true);

        for (const funcCall of functionCalls) {
            // Check whether this matches the address(uint) pattern.
            if (!this.isAddressUintConversion(funcCall)) {
                continue;
            }

            // Check whether it is already wrapped with payable().
            if (isAlreadyWrappedWithPayable(funcCall as Expression)) {
                continue;
            }

            // Capture the argument type and record the reason.
            const arg = funcCall.vArguments[0];
            const argTypeString = (arg as any).typeString || 'unknown';

            targets.push({
                node: funcCall,
                reason: `address(${argTypeString})`
            });
        }

        return targets;
    }

    /**
     * Remove duplicates so the same node is not processed twice.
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
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        this.convertedCount = 0;

        // Collect conversion targets.
        const targets = this.collectAddressUintConversions(node);
        const uniqueTargets = this.deduplicateTargets(targets);

        if (uniqueTargets.length === 0) {
            console.log('[UintToAddressPayable] No address(uint/bytes20) conversions found');
            return;
        }

        console.log(`[UintToAddressPayable] Found ${uniqueTargets.length} address(uint/bytes20) conversion(s)`);

        // Modify the AST node structure.
        for (const target of uniqueTargets) {
            const success = wrapExpressionWithPayable(target.node as Expression, context);
            if (success) {
                this.convertedCount++;
                console.log(`  [APPLIED] ${target.reason}`);
            } else {
                console.warn(`  [FAILED] ${target.reason}`);
            }
        }

        console.log(`[UintToAddressPayable] Wrapped ${this.convertedCount}/${uniqueTargets.length} with payable() successfully`);
    }
}
