/**
 * address-bytes-conversion.ts
 * 
 * Solidity 0.8 New Restriction: restrictions on address ↔ bytesXX conversions
 * 
 * Breaking Change (0.8.0):
 * - conversions between address (160 bits) and bytesXX types are disallowed
 * - address corresponds to 20 bytes = bytes20, but it is treated as a different category
 * 
 * Relevant patterns:
 * 1. bytes32(bytes20(address(0))) is OK (explicit multi-step conversion)
 * 2. bytes32(bytes20(payable(0))) is invalid (address payable is not allowed)
 * 3. bytes32(address(...)) is invalid (direct conversion)
 * 4. address(bytes32(...)) is invalid (direct conversion)
 * 
 * Patterns handled by this fix:
 * - `bytesXX(payable(...))` → `bytesXX(address(...))` (remove payable())
 * - `address(bytesXX(payable(...)))` → `address(bytesXX(...))` (remove payable())
 * 
 * Reason: the v0.5 conversion path may add `address payable`, and in v0.8
 * conversions from `address payable` to `bytesXX` are disallowed.
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class AddressBytesConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'addressBytesConversion';
    readonly description = 'Remove payable() wrapper from address literals in bytesXX conversions (0.8 compatibility)';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Check whether the type name is a bytesXX type.
     */
    private isBytesType(typeName: string | null): boolean {
        if (!typeName) return false;
        return /^bytes\d{1,2}$/.test(typeName);
    }

    /**
     * Get the type name from a FunctionCall.
     */
    private getTypeName(funcCall: FunctionCall): string | null {
        const expr = funcCall.vExpression;
        
        if (expr instanceof Identifier) {
            return expr.name;
        }

        return null;
    }

    /**
     * Check whether the FunctionCall is a payable(...) call.
     */
    private isPayableCall(funcCall: FunctionCall): boolean {
        if (funcCall.kind !== FunctionCallKind.TypeConversion) {
            return false;
        }

        const expr = funcCall.vExpression;
        if (!(expr instanceof Identifier)) {
            return false;
        }

        return expr.name === 'payable';
    }

    /**
     * Check whether the FunctionCall is an address(...) call.
     */
    private isAddressCall(funcCall: FunctionCall): boolean {
        if (funcCall.kind !== FunctionCallKind.TypeConversion) {
            return false;
        }

        const expr = funcCall.vExpression;
        if (!(expr instanceof Identifier)) {
            return false;
        }

        return expr.name === 'address' || expr.name === 'address payable';
    }

    /**
     * Main process: remove payable(...) when it appears inside a type conversion.
     */
    process(node: SourceUnit, context: ASTContext): void {
        let fixCount = 0;

        // Traverse all FunctionCall nodes.
        for (const funcCall of node.getChildrenByType(FunctionCall, true)) {
            // Check whether this is a type-conversion call.
            if (funcCall.kind !== FunctionCallKind.TypeConversion) {
                continue;
            }

            // Check that there is exactly one argument.
            if (funcCall.vArguments.length !== 1) {
                continue;
            }

            const arg = funcCall.vArguments[0];

            // Detect and fix these patterns:
            // 1. anyType(payable(...)) → anyType(...) when the argument is a payable call
            // 2. anyType(anotherType(payable(...))) → anyType(anotherType(...)) for nested payable calls

            this.fixPayableInArgument(funcCall, arg, context);
            if (this.processedNodes.has((funcCall as any).id)) {
                fixCount++;
            }
        }

        if (fixCount > 0) {
            console.log(`[AddressBytesConversion] Fixed ${fixCount} payable() wrapper(s)`);
        }
    }

    private processedNodes = new Set<number>();

    /**
     * Remove payable(...) from an argument recursively.
     */
    private fixPayableInArgument(parent: FunctionCall, arg: ASTNode, context: ASTContext): boolean {
        if (!(arg instanceof FunctionCall)) {
            return false;
        }

        const argCall = arg as FunctionCall;

        // Pattern 1: direct payable(...) call.
        if (this.isPayableCall(argCall)) {
            if (argCall.vArguments.length === 1) {
                const innerArg = argCall.vArguments[0];
                parent.vArguments[0] = innerArg;
                innerArg.parent = parent;
                console.log('[APPLIED] AddressBytesConversionUpgrader: removed payable(...)');
                this.processedNodes.add((parent as any).id);
                return true;
            }
        }

        // Pattern 2: recursively handle payable(...) nested inside type conversions.
        if (argCall.kind === FunctionCallKind.TypeConversion && argCall.vArguments.length === 1) {
            const innerArg = argCall.vArguments[0];
            if (this.fixPayableInArgument(argCall, innerArg, context)) {
                console.log('[APPLIED] AddressBytesConversionUpgrader: removed nested payable(...)');
                this.processedNodes.add((parent as any).id);
                return true;
            }
        }

        return false;
    }
}
