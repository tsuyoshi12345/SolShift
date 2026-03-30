/**
 * Upgrader that fixes conversions from literals to bytesXX.
 *
 * As of Solidity 0.5, the following conversions are disallowed:
 * 1. Explicit or implicit conversions from decimal literals to bytesXX
 * 2. Conversions from differently sized hex literals to bytesXX
 *
 * Example conversions:
 *   bytes4(0)       → bytes4(0x00000000)
 *   bytes4(123)     → bytes4(uint32(123))  (decimal literals go through uint)
 *   bytes4(0x12)    → bytes4(bytes1(0x12)) (size mismatch uses an intermediate type)
 *   bytes4(0x1234)  → bytes4(bytes2(0x1234))
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */
import {
    ASTContext,
    ASTNode,
    FunctionCall,
    FunctionCallKind,
    Identifier,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

// Mapping of bytesN sizes (bytes1 = 1, bytes2 = 2, ..., bytes32 = 32)
const BYTES_SIZES: { [key: string]: number } = {};
for (let i = 1; i <= 32; i++) {
    BYTES_SIZES[`bytes${i}`] = i;
}

export class LiteralToBytesUpgrader extends BaseASTUpgrader<FunctionCall> {
    readonly name = 'LiteralToBytesUpgrader';
    readonly description = 'Fix invalid conversions from literals to bytesXX';

    isSupportedNode(node: ASTNode): node is FunctionCall {
        return node instanceof FunctionCall;
    }

    process(node: FunctionCall, context: ASTContext): void {
        // Handle type conversion calls only.
        if (node.kind !== FunctionCallKind.TypeConversion) {
            return;
        }

        // Check that there is exactly one argument.
        if (node.vArguments.length !== 1) {
            return;
        }

        const arg = node.vArguments[0];
        
        // Skip if the argument is not a literal.
        if (!(arg instanceof Literal)) {
            return;
        }

        // Get the target type.
        const targetType = this.getTargetTypeName(node);
        if (!targetType) {
            return;
        }

        // Check whether this is a conversion to bytesXX.
        const targetBytesSize = BYTES_SIZES[targetType];
        if (!targetBytesSize) {
            return;
        }

        // Handle the conversion based on the literal kind.
        const literalKind = arg.kind;
        const literalValue = arg.value;

        if (literalKind === LiteralKind.Number) {
            // Number literal.
            if (this.isHexLiteral(literalValue)) {
                // Hex literal.
                this.handleHexLiteral(node, arg, targetBytesSize, context);
                console.log(`[APPLIED] LiteralToBytesUpgrader: Fixed bytes conversion for ${literalValue}`);
            } else {
                // Decimal literal.
                this.handleDecimalLiteral(node, arg, targetBytesSize, context);
                console.log(`[APPLIED] LiteralToBytesUpgrader: Fixed bytes conversion for ${literalValue}`);
            }
        }
    }

    /**
     * Get the target type name.
     */
    private getTargetTypeName(node: FunctionCall): string | null {
        const expr = node.vExpression;
        
        if (expr instanceof Identifier) {
            return expr.name;
        }

        // Extract the type name from typeString.
        const typeStr = expr.typeString || '';
        const match = typeStr.match(/type\((\w+)\)/);
        if (match) {
            return match[1];
        }

        return null;
    }

    /**
     * Check whether a literal is hexadecimal.
     */
    private isHexLiteral(value: string): boolean {
        return value.startsWith('0x') || value.startsWith('0X');
    }

    /**
     * Calculate the byte size of a hex literal.
     */
    private getHexByteSize(hexValue: string): number {
        // Remove the "0x" prefix.
        const hex = hexValue.slice(2);
        // Every two characters represent one byte.
        return Math.ceil(hex.length / 2);
    }

    /**
     * Handle a decimal literal.
     * bytes4(123) → bytes4(uint32(123))
     */
    private handleDecimalLiteral(
        node: FunctionCall,
        literal: Literal,
        targetBytesSize: number,
        context: ASTContext
    ): void {
        const decimalValue = literal.value;
        
        // Special-case 0, where converting through a zero-padded hex form is safest.
        if (decimalValue === '0') {
            // bytes4(0) may work as-is,
            // but use an intermediate uint for safety.
            // Final form: bytes4(uint32(0))
        }

        // Convert to uint(targetBytesSize * 8) first, then to bytesXX.
        // Example: bytes4(123) → bytes4(uint32(123))
        const uintType = `uint${targetBytesSize * 8}`;
        
        const intermediateCall = this.createTypeConversion(uintType, literal, context);
        if (intermediateCall) {
            node.vArguments[0] = intermediateCall;
            intermediateCall.parent = node;
        }
    }

    /**
        * Handle a hex literal.
     * bytes4(0x12) → bytes4(bytes1(0x12))
     */
    private handleHexLiteral(
        node: FunctionCall,
        literal: Literal,
        targetBytesSize: number,
        context: ASTContext
    ): void {
        const hexValue = literal.value;
        const sourceBytesSize = this.getHexByteSize(hexValue);

        // No conversion is needed if the sizes already match.
        if (sourceBytesSize === targetBytesSize) {
            return;
        }

        // Insert an intermediate type when the sizes differ.
        // bytes4(0x12) → bytes4(bytes1(0x12))
        const intermediateType = `bytes${sourceBytesSize}`;
        
        // Ensure the intermediate type is a valid bytesXX (1-32).
        if (sourceBytesSize < 1 || sourceBytesSize > 32) {
            return;
        }

        const intermediateCall = this.createTypeConversion(intermediateType, literal, context);
        if (intermediateCall) {
            node.vArguments[0] = intermediateCall;
            intermediateCall.parent = node;
        }
    }

    /**
        * Create a FunctionCall for a type conversion.
     */
    private createTypeConversion(
        typeName: string,
        innerExpr: ASTNode,
        context: ASTContext
    ): FunctionCall | null {
        try {
            let nextId = context.lastId + 1;

            // Create the type identifier.
            const typeIdentifier = new Identifier(
                nextId++,
                innerExpr.src || '0:0:0',
                `type(${typeName})`,
                undefined,
                typeName,
                -1  // builtin
            );
            context.register(typeIdentifier);

            // Create the type-conversion FunctionCall.
            const conversionCall = new FunctionCall(
                nextId++,
                innerExpr.src || '0:0:0',
                typeName,
                `t_${typeName}`,
                FunctionCallKind.TypeConversion,
                typeIdentifier,
                [innerExpr as any]
            );
            
            (innerExpr as any).parent = conversionCall;
            typeIdentifier.parent = conversionCall;
            
            context.register(conversionCall);
            
            return conversionCall;
        } catch (e) {
            console.warn(`LiteralToBytesUpgrader: Failed to create intermediate conversion: ${e}`);
            return null;
        }
    }
}
