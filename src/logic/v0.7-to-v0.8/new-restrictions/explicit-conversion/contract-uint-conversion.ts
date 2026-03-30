/**
 * contract-uint-conversion.ts
 * 
 * Solidity 0.8 New Restriction: direct integer-to-contract conversions are restricted
 * 
 * Breaking Change (0.8.0):
 * - Contract(uint) is disallowed
 * - you cannot change both the type category (uint → address → Contract) and width (256 → 160) at once
 * - an intermediate type is required
 * 
 * Conversion algorithm:
 * - Contract(uint_val) → Contract(address(uint160(uint_val)))
 * - Contract(uint256_val) → Contract(address(uint160(uint256_val)))
 * 
 * Conversion steps:
 * 1. uint/uint256 → uint160: change width
 * 2. uint160 → address: change type category
 * 3. address → Contract: change type category
 * 
 * Examples:
 * - MyContract(myUint) → MyContract(address(uint160(myUint)))
 * - IToken(tokenId) → IToken(address(uint160(tokenId)))
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    ElementaryTypeNameExpression,
    Identifier,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Upgrader that rewrites Contract(uint) conversions to Contract(address(uint160(...))).
 */
export class ContractUintConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'contractUintConversion';
    readonly description = 'Convert Contract(uint) to Contract(address(uint160(uint))) in 0.8';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || 
               node.constructor.name === 'SourceUnit' ||
               (node as any).type === 'SourceUnit';
    }

    /**
     * Get the node type.
     */
    private getNodeType(node: ASTNode): string {
        return (node as any).type || node.constructor.name;
    }

    /**
     * Check whether this is a conversion to a contract type.
     */
    private isContractTypeConversion(funcCall: FunctionCall): boolean {
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);

        // Conversion to UserDefinedTypeName (contract/interface type).
        if (exprType === 'UserDefinedTypeNameExpression') {
            return true;
        }

        // Identifier referencing a contract name.
        if (exprType === 'Identifier') {
            const typeDesc = (expr as any).typeDescriptions;
            if (typeDesc && typeDesc.typeString) {
                // Pattern such as "type(contract MyContract)".
                if (typeDesc.typeString.includes('contract ') || 
                    typeDesc.typeString.includes('interface ')) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Check whether the argument has a uint type.
     */
    private isUintArgument(arg: ASTNode): boolean {
        const nodeType = this.getNodeType(arg);

        // For identifiers, decide based on type information.
        if (nodeType === 'Identifier') {
            const typeDesc = (arg as any).typeDescriptions;
            if (typeDesc && typeDesc.typeString) {
                const typeStr = typeDesc.typeString;
                // Check uint, uint256, uint160, etc.
                if (/^uint\d*$/.test(typeStr)) {
                    return true;
                }
            }
        }

        // FunctionCall used as a type conversion.
        if (nodeType === 'FunctionCall') {
            const funcCall = arg as FunctionCall;
            const expr = funcCall.vExpression;
            const exprNodeType = this.getNodeType(expr);

            if (exprNodeType === 'ElementaryTypeNameExpression') {
                const typeExpr = expr as ElementaryTypeNameExpression;
                const typeName = typeof typeExpr.typeName === 'string'
                    ? typeExpr.typeName
                    : typeExpr.typeName.name;
                
                if (/^uint\d*$/.test(typeName)) {
                    return true;
                }
            }
        }

        // Literal case (integer literal).
        if (nodeType === 'Literal') {
            const typeDesc = (arg as any).typeDescriptions;
            if (typeDesc && typeDesc.typeString) {
                // Pattern such as "int_const 123".
                if (typeDesc.typeString.includes('int_const')) {
                    return true;
                }
            }
        }

        // Generic typeDescriptions fallback.
        const typeDesc = (arg as any).typeDescriptions;
        if (typeDesc && typeDesc.typeString) {
            if (/^uint\d*$/.test(typeDesc.typeString)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Collect target nodes.
     */
    private collectInvalidConversions(sourceUnit: SourceUnit): FunctionCall[] {
        const invalidConversions: FunctionCall[] = [];

        for (const funcCall of sourceUnit.getChildrenByType(FunctionCall, true)) {
            // Skip when this is not a conversion to a contract type.
            if (!this.isContractTypeConversion(funcCall)) continue;
            if (funcCall.vArguments.length !== 1) continue;

            const arg = funcCall.vArguments[0];

            // Only handle uint-typed arguments.
            if (this.isUintArgument(arg)) {
                invalidConversions.push(funcCall);
            }
        }

        return invalidConversions;
    }

    /**
     * Get the contract type name.
     */
    private getContractTypeName(funcCall: FunctionCall): string {
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);

        if (exprType === 'UserDefinedTypeNameExpression') {
            // Get the name from typeName.
            if ((expr as any).typeName) {
                const typeName = (expr as any).typeName;
                if (typeof typeName === 'string') {
                    return typeName;
                }
                if (typeName.name) {
                    return typeName.name;
                }
                // Handle the pathNode form if present.
                if (typeName.pathNode && typeName.pathNode.name) {
                    return typeName.pathNode.name;
                }
            }
            // Handle a direct name property if present.
            if ((expr as any).name) {
                return (expr as any).name;
            }
        }

        if (exprType === 'Identifier') {
            return (expr as Identifier).name;
        }

        return 'UnknownContract';
    }

    /**
     * Perform the AST-level transformation: Contract(uint) → Contract(address(uint160(uint))).
     */
    private transformConversionsInAST(
        conversions: FunctionCall[],
        context: ASTContext
    ): void {
        for (const funcCall of conversions) {
            const arg = funcCall.vArguments[0];
            const contractTypeName = this.getContractTypeName(funcCall);

            try {
                let nextId = context.lastId + 1;

                // Create uint160(arg).
                const uint160Identifier = new Identifier(
                    nextId++,
                    arg.src || '0:0:0',
                    'type(uint160)',
                    undefined,
                    'uint160',
                    -1
                );
                context.register(uint160Identifier);

                const uint160Call = new FunctionCall(
                    nextId++,
                    arg.src || '0:0:0',
                    'uint160',
                    't_uint160',
                    FunctionCallKind.TypeConversion,
                    uint160Identifier,
                    [arg as any]
                );
                (arg as any).parent = uint160Call;
                uint160Identifier.parent = uint160Call;
                context.register(uint160Call);

                // Create address(uint160(arg)).
                const addressIdentifier = new Identifier(
                    nextId++,
                    arg.src || '0:0:0',
                    'type(address)',
                    undefined,
                    'address',
                    -1
                );
                context.register(addressIdentifier);

                const addressCall = new FunctionCall(
                    nextId++,
                    arg.src || '0:0:0',
                    'address',
                    't_address',
                    FunctionCallKind.TypeConversion,
                    addressIdentifier,
                    [uint160Call]
                );
                uint160Call.parent = addressCall;
                addressIdentifier.parent = addressCall;
                context.register(addressCall);

                // Replace the original argument with address(uint160(arg)).
                funcCall.vArguments[0] = addressCall;
                addressCall.parent = funcCall;

                console.log(`[APPLIED] ContractUintConversion: ${contractTypeName}(uint) → ${contractTypeName}(address(uint160(uint)))`);
            } catch (e) {
                console.warn(`[ContractUintConversion] AST transformation failed: ${contractTypeName}: ${e}`);
            }
        }
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        // Collect invalid conversions.
        const invalidConversions = this.collectInvalidConversions(node);

        if (invalidConversions.length === 0) {
            console.log('[ContractUintConversion] No invalid Contract(uint) conversions found');
            return;
        }

        console.log(`[ContractUintConversion] Found ${invalidConversions.length} invalid conversion(s)`);

        // Apply the AST-level transformation.
        this.transformConversionsInAST(invalidConversions, context);

        console.log('[ContractUintConversion] Contract(uint) conversions upgraded successfully');
    }
}
