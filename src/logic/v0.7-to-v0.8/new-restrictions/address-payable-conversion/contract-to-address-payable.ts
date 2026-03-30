/**
 * Contract/This to Address Payable Conversion Upgrader (AST Node Structure Change Version)
 *
 * In Solidity 0.8, address(contract) and address(this) always return a non-payable address.
 * Previously, this depended on whether the contract could receive Ether.
 *
 * This version inspects only the AST node structure rather than source code
 * to detect conversion targets and adjusts the AST node structure so that ASTWriter
 * can generate the correct source code.
 *
 * Conversion examples:
 *   address(c)     → payable(address(c))     (when c has a contract type)
 *   address(this)  → payable(address(this))
 *
 * Detection criteria:
 *   - FunctionCall (type conversion)
 *   - vExpression is an ElementaryTypeNameExpression whose typeName is "address"
 *   - the argument type is a contract type or the this keyword
 *   - not already wrapped with payable()
 *
 * Note:
 *   - The address payable produced by payable(address(...)) can still be implicitly converted
 *     wherever a regular address is required, so applying this uniformly is safe
 */

import {
    SourceUnit,
    FunctionCall,
    ASTNode,
    ASTContext,
    Identifier,
    ElementaryTypeNameExpression,
    MemberAccess,
    FunctionDefinition,
    ContractDefinition,
    ContractKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';
import { wrapExpressionWithPayable, isPayableCall } from '../../../helpers/payable-wrap';

/** Pattern for contract types */
const CONTRACT_TYPE_PATTERN = /^contract\s+\w+/;

interface ConversionTarget {
    node: FunctionCall;
    reason: string;
}

export class ContractToAddressPayableUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'contractToAddressPayable';
    readonly description = 'Wrap address(contract) and address(this) with payable() for address payable conversion (AST Node Change)';

    private convertedCount: number = 0;

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node.type === 'SourceUnit';
    }

    /**
     * Check whether the type is a contract type.
     */
    private isContractType(typeString: string): boolean {
        if (!typeString) return false;
        const normalized = typeString.trim();
        return CONTRACT_TYPE_PATTERN.test(normalized);
    }

    /**
     * Check whether the argument is the this keyword using AST structure only.
     *
     * AST structure for this:
     *   Identifier { name: 'this' }
     */
    private isThisKeyword(arg: ASTNode): boolean {
        if (arg.type === 'Identifier') {
            const identifier = arg as Identifier;
            return identifier.name === 'this';
        }
        return false;
    }

    /**
     * Check whether the FunctionCall is an address() type conversion using AST structure only.
     *
     * AST structure for address(x):
     *   FunctionCall {
     *     kind: 'typeConversion',
     *     vExpression: ElementaryTypeNameExpression { typeName: 'address' },
     *     vArguments: [x]
     *   }
     */
    private isAddressTypeConversion(funcCall: FunctionCall): boolean {
        // Check whether vExpression is an ElementaryTypeNameExpression.
        const expr = funcCall.vExpression;
        if (!expr || expr.type !== 'ElementaryTypeNameExpression') {
            return false;
        }

        const typeExpr = expr as ElementaryTypeNameExpression;
        
        // Check whether typeName is 'address'.
        const typeName = (typeExpr as any).typeName;
        if (typeName) {
            const name = typeof typeName === 'string' ? typeName : typeName.name;
            if (name !== 'address') {
                return false;
            }
        } else {
            // Fall back to typeString.
            const typeString = (typeExpr as any).typeString || '';
            if (!typeString.includes('type(address)')) {
                return false;
            }
        }

        return true;
    }

    /**
     * Check whether the FunctionCall matches address(contract) or address(this) using AST structure only.
     */
    private isAddressContractConversion(funcCall: FunctionCall): { isMatch: boolean; reason: string } {
        // Check whether this is an address() type conversion.
        if (!this.isAddressTypeConversion(funcCall)) {
            return { isMatch: false, reason: '' };
        }

        // Check that there is exactly one argument.
        const args = funcCall.vArguments;
        if (!args || args.length !== 1) {
            return { isMatch: false, reason: '' };
        }

        const arg = args[0];

        // Check whether the argument is the this keyword.
        if (this.isThisKeyword(arg)) {
            return { isMatch: true, reason: 'address(this)' };
        }

        // Check whether the argument has a contract type.
        const argTypeString = (arg as any).typeString || '';
        if (this.isContractType(argTypeString)) {
            return { isMatch: true, reason: `address(${argTypeString})` };
        }

        return { isMatch: false, reason: '' };
    }

    /**
     * Check whether the FunctionCall is already wrapped with payable() using AST structure only.
     */
    private isAlreadyWrappedWithPayable(funcCall: FunctionCall): boolean {
        const parent = funcCall.parent;
        
        if (!parent) return false;
        
        // Check whether the parent is a FunctionCall and specifically payable().
        if (parent.type === 'FunctionCall') {
            return isPayableCall(parent as FunctionCall);
        }
        
        return false;
    }

    /**
     * Check whether address(expr) is used as the receiver of a library using-for method call.
     * Example: address(_fromToken).asmApprove(...) — the pattern for using CheckedERC20 for address.
     * Wrapping it with payable() changes it to address payable, which no longer matches using ... for address.
     */
    private isLibraryUsingForReceiver(funcCall: FunctionCall): boolean {
        const parent = funcCall.parent;
        if (!parent || !(parent instanceof MemberAccess)) return false;
        
        // Check whether this address() conversion is the vExpression of MemberAccess.
        if ((parent as MemberAccess).vExpression !== funcCall) return false;
        
        // Check whether MemberAccess resolves to a library function.
        const refDecl = (parent as any).vReferencedDeclaration;
        if (!refDecl || !(refDecl instanceof FunctionDefinition)) return false;
        
        const parentContract = refDecl.parent;
        if (!parentContract || !(parentContract instanceof ContractDefinition)) return false;
        
        return parentContract.kind === ContractKind.Library;
    }

    /**
     * Collect target address(contract)/address(this) conversions using AST structure only.
     */
    private collectAddressContractConversions(sourceUnit: SourceUnit): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const functionCalls = sourceUnit.getChildrenByType(FunctionCall);

        for (const funcCall of functionCalls) {
            // Check whether this matches address(contract) or address(this).
            const { isMatch, reason } = this.isAddressContractConversion(funcCall);
            if (!isMatch) {
                continue;
            }

            // Check whether it is already wrapped with payable().
            if (this.isAlreadyWrappedWithPayable(funcCall)) {
                continue;
            }

            // Skip when used as the receiver of a library using-for method call.
            // Wrapping with payable() would stop it from matching using Lib for address.
            if (this.isLibraryUsingForReceiver(funcCall)) {
                continue;
            }

            targets.push({
                node: funcCall,
                reason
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
        const targets = this.collectAddressContractConversions(node);
        const uniqueTargets = this.deduplicateTargets(targets);

        if (uniqueTargets.length === 0) {
            console.log('[ContractToAddressPayable] No address(contract)/address(this) conversions found');
            return;
        }

        console.log(`[ContractToAddressPayable] Found ${uniqueTargets.length} address(contract/this) conversion(s)`);

        // Modify the AST node structure.
        for (const target of uniqueTargets) {
            const success = wrapExpressionWithPayable(target.node, context);
            if (success) {
                this.convertedCount++;
                console.log(`  [APPLIED] ${target.reason}`);
            } else {
                console.warn(`  [FAILED] ${target.reason}`);
            }
        }

        console.log(`[ContractToAddressPayable] Wrapped ${this.convertedCount}/${uniqueTargets.length} with payable() successfully`);
    }
}
