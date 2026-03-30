/**
 * Upgrader that rewrites bytesX <-> uintY conversions through an intermediate type.
 *
 * Starting in Solidity 0.5, direct conversions between differently sized bytesX
 * and uintY types are forbidden. bytesX is right-padded while uintY is
 * left-padded, so direct conversion can produce unexpected results.
 *
 * Conversion rules:
 * - bytesN -> uintM (N*8 != M): first convert to uint(N*8), then to uintM
 *   Example: uint8(bytes3(x)) -> uint8(uint24(bytes3(x)))
 *   Example: uint64(bytes4(x)) -> uint64(uint32(bytes4(x)))
 *
 * - uintN -> bytesM (N != M*8): first convert to bytes(N/8), then to bytesM
 *   Example: bytes4(uint64(x)) -> bytes4(bytes8(uint64(x)))
 *
 * Additional Solidity 0.5 handling:
 * - Comparing address with 0/0x0: addr != 0 -> addr != address(0)
 * - Assigning 0/0x0 to address: return 0 -> return address(0)
 * - Comparing bytes1 with integer literals: b[0] >= 48 -> uint8(b[0]) >= 48
 */
import {
    ASTContext,
    ASTNode,
    Assignment,
    BinaryOperation,
    FunctionCall,
    FunctionCallKind,
    Identifier,
    IndexAccess,
    Literal,
    LiteralKind,
    MemberAccess,
    FunctionDefinition,
    ContractDefinition,
    ContractKind,
    Return,
    VariableDeclarationStatement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';
import {
    isNonZeroIntegerLiteral,
    createAddressUint160Call
} from '../deprecated/conversion/address-literal-zero';

// bytesN size mapping (bytes1 = 1, bytes2 = 2, ..., bytes32 = 32)
const BYTES_SIZES: { [key: string]: number } = {};
for (let i = 1; i <= 32; i++) {
    BYTES_SIZES[`bytes${i}`] = i;
}

// uintN size mapping (uint8 = 1, uint16 = 2, ..., uint256 = 32)
const UINT_SIZES: { [key: string]: number } = {};
for (let i = 8; i <= 256; i += 8) {
    UINT_SIZES[`uint${i}`] = i / 8;
}

// intN size mapping
const INT_SIZES: { [key: string]: number } = {};
for (let i = 8; i <= 256; i += 8) {
    INT_SIZES[`int${i}`] = i / 8;
}

export class BytesUintConversionUpgrader extends BaseASTUpgrader<ASTNode> {
    readonly name = 'BytesUintConversionUpgrader';
    readonly description = 'Rewrite bytesX <-> uintY conversions through intermediate types and fix integer literal comparisons for address/bytes';

    isSupportedNode(node: ASTNode): node is ASTNode {
        return node instanceof FunctionCall || 
               node instanceof BinaryOperation ||
               node instanceof Return ||
               node instanceof Assignment ||
               node instanceof VariableDeclarationStatement;
    }

    process(node: ASTNode, context: ASTContext): void {
        if (node instanceof FunctionCall) {
            this.processFunctionCall(node, context);
        } else if (node instanceof BinaryOperation) {
            this.processBinaryOperation(node, context);
        } else if (node instanceof Return) {
            this.processReturn(node, context);
        } else if (node instanceof Assignment) {
            this.processAssignment(node, context);
        } else if (node instanceof VariableDeclarationStatement) {
            this.processVariableDeclaration(node, context);
        }
    }

    /**
     * Process Return statements:
     *   return 0x0 (address type) -> return address(0)
     *   return 0xdead (address type) -> return address(uint160(0xdead))
     */
    private processReturn(node: Return, context: ASTContext): void {
        if (!node.vExpression) return;
        
        // Case 1: zero literal.
        if (this.isZeroLiteral(node.vExpression) && this.isAddressContext(node)) {
            const addressCall = this.createAddressZeroConversion(node.vExpression, context);
            if (addressCall) {
                (node as any).vExpression = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: return 0/0x0 → return address(0)`);
            }
            return;
        }

        // Case 2: non-zero integer literal.
        if (isNonZeroIntegerLiteral(node.vExpression) && this.isAddressContext(node)) {
            const addressCall = createAddressUint160Call(node.vExpression, context);
            if (addressCall) {
                (node as any).vExpression = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: return integer literal -> return address(uint160())`);
            }
        }
    }

    /**
     * Process Assignment nodes by converting integer literal assignments to address variables.
     *   address = 0x0   -> address = address(0)
     *   address = 0xb1  -> address = address(uint160(0xb1))
     */
    private processAssignment(node: Assignment, context: ASTContext): void {
        const left = node.vLeftHandSide;
        const right = node.vRightHandSide;
        
        if (!this.isAddressType(left.typeString)) return;

        // Case 1: zero literal.
        if (this.isZeroLiteral(right)) {
            const addressCall = this.createAddressZeroConversion(right, context);
            if (addressCall) {
                (node as any).vRightHandSide = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: address = 0x0 → address = address(0)`);
            }
            return;
        }

        // Case 2: non-zero integer literal.
        if (isNonZeroIntegerLiteral(right)) {
            const addressCall = createAddressUint160Call(right, context);
            if (addressCall) {
                (node as any).vRightHandSide = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: address = integer literal -> address = address(uint160())`);
            }
        }
    }

    /**
     * Process VariableDeclarationStatement nodes by converting integer literal
     * initializers for address variables.
     *   address x = 0x0   -> address x = address(0)
     *   address x = 0xb1  -> address x = address(uint160(0xb1))
     */
    private processVariableDeclaration(node: VariableDeclarationStatement, context: ASTContext): void {
        const initialValue = node.vInitialValue;
        if (!initialValue) return;
        
        const declarations = node.vDeclarations;
        if (declarations.length === 0) return;

        const firstDecl = declarations[0];
        if (!this.isAddressType(firstDecl.typeString)) return;

        // Case 1: zero literal.
        if (this.isZeroLiteral(initialValue)) {
            const addressCall = this.createAddressZeroConversion(initialValue, context);
            if (addressCall) {
                (node as any).vInitialValue = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: address x = 0x0 → address x = address(0)`);
            }
            return;
        }

        // Case 2: non-zero integer literal.
        if (isNonZeroIntegerLiteral(initialValue)) {
            const addressCall = createAddressUint160Call(initialValue, context);
            if (addressCall) {
                (node as any).vInitialValue = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: address x = integer literal -> address x = address(uint160())`);
            }
        }
    }

    /**
     * Process BinaryOperation nodes.
     * - Compare address with 0/0x0: addr != 0x0 -> addr != address(0)
     * - Compare bytes1 with integer literals: b[0] >= 48 -> uint8(b[0]) >= 48
     */
    private processBinaryOperation(node: BinaryOperation, context: ASTContext): void {
        const left = node.vLeftExpression;
        const right = node.vRightExpression;
        
        // Only comparison operators are relevant.
        if (!['==', '!=', '<', '<=', '>', '>='].includes(node.operator)) {
            return;
        }

        // Pattern 1: compare address with 0/0x0.
        if (this.isAddressType(left.typeString) && this.isZeroLiteral(right)) {
            const addressCall = this.createAddressZeroConversion(right, context);
            if (addressCall) {
                (node as any).vRightExpression = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: address != 0 → address != address(0)`);
            }
        } else if (this.isAddressType(right.typeString) && this.isZeroLiteral(left)) {
            const addressCall = this.createAddressZeroConversion(left, context);
            if (addressCall) {
                (node as any).vLeftExpression = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: 0 != address → address(0) != address`);
            }
        }
        // Pattern 1b: compare address with non-zero integer literals.
        else if (this.isAddressType(left.typeString) && isNonZeroIntegerLiteral(right)) {
            const addressCall = createAddressUint160Call(right, context);
            if (addressCall) {
                (node as any).vRightExpression = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: address != integer literal -> address != address(uint160())`);
            }
        } else if (this.isAddressType(right.typeString) && isNonZeroIntegerLiteral(left)) {
            const addressCall = createAddressUint160Call(left, context);
            if (addressCall) {
                (node as any).vLeftExpression = addressCall;
                addressCall.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: integer literal != address -> address(uint160()) != address`);
            }
        }
        
        // Pattern 2: compare bytes1 with integer literals.
        // bytes1 (b[0]) >= 48 -> uint8(b[0]) >= 48
        if (this.isBytesElementAccess(left) && this.isIntLiteral(right)) {
            const uint8Call = this.createUint8Conversion(left, context);
            if (uint8Call) {
                (node as any).vLeftExpression = uint8Call;
                uint8Call.parent = node;
                console.log(`[APPLIED] BytesUintConversionUpgrader: bytes1 >= int → uint8(bytes1) >= int`);
            }
        } else if (this.isBytesElementAccess(right) && this.isIntLiteral(left)) {
            const uint8Call = this.createUint8Conversion(right, context);
            if (uint8Call) {
                (node as any).vRightExpression = uint8Call;
                uint8Call.parent = node;
                console.log(`[BytesUintConversion] int >= bytes1 → int >= uint8(bytes1)`);
            }
        }
    }

    /**
     * Process FunctionCall nodes, including the original logic and 0x0 argument rewrites.
     */
    private processFunctionCall(node: FunctionCall, context: ASTContext): void {
        // First, rewrite 0x0 arguments when the parameter expects an address.
        this.processFunctionCallArguments(node, context);
        
        // Then handle type conversion calls from the original logic.
        if (node.kind !== FunctionCallKind.TypeConversion) {
            return;
        }

        // Type conversion calls should have exactly one argument.
        if (node.vArguments.length !== 1) {
            return;
        }

        const arg = node.vArguments[0];
        const targetType = this.getTargetTypeName(node);
        const sourceType = this.getSourceTypeName(arg);

        if (!targetType || !sourceType) {
            return;
        }

        // Fix address/address payable -> bytesXX conversions.
        // The outer node is already bytesXX(arg), so only insert the intermediate conversion.
        // Correct chain: bytesXX(bytes20(uint160(addressExpr)))
        if ((sourceType === 'address' || sourceType === 'address payable') && this.isBytesType(targetType)) {
            const uint160Call = this.createTypeConversion('uint160', arg, context);
            if (uint160Call) {
                if (targetType === 'bytes20') {
                    // bytes20(uint160(addressExpr)) - uint160 and bytes20 have the same size (20 bytes).
                    node.vArguments[0] = uint160Call;
                    uint160Call.parent = node;
                } else {
                    // bytesXX(bytes20(uint160(addressExpr))) - insert bytes20 as an intermediate type.
                    const bytes20Call = this.createTypeConversion('bytes20', uint160Call, context);
                    if (bytes20Call) {
                        node.vArguments[0] = bytes20Call;
                        bytes20Call.parent = node;
                    }
                }
                console.log(`[APPLIED] BytesUintConversionUpgrader: fixed ${sourceType} -> uint160 -> bytes20 -> ${targetType}`);
            }
            return;
        }

        // Fix bytesXX -> address/address payable conversions.
        // The outer node is already address(arg), so only insert the intermediate conversion.
        // Correct chain: address(uint160(bytes20(bytesXXExpr)))
        if (this.isBytesType(sourceType) && (targetType === 'address' || targetType === 'address payable')) {
            if (sourceType === 'bytes20') {
                // address(uint160(bytes20Expr)) - bytes20 and uint160 have the same size (20 bytes).
                const uint160Call = this.createTypeConversion('uint160', arg, context);
                if (uint160Call) {
                    node.vArguments[0] = uint160Call;
                    uint160Call.parent = node;
                }
            } else {
                // address(uint160(bytes20(bytesXXExpr))) - insert bytes20 as an intermediate type.
                const bytes20Call = this.createTypeConversion('bytes20', arg, context);
                if (bytes20Call) {
                    const uint160Call = this.createTypeConversion('uint160', bytes20Call, context);
                    if (uint160Call) {
                        node.vArguments[0] = uint160Call;
                        uint160Call.parent = node;
                    }
                }
            }
            console.log(`[APPLIED] BytesUintConversionUpgrader: fixed ${sourceType} -> bytes20 -> uint160 -> ${targetType}`);
            return;
        }

        // Check whether this is a bytesN -> uintM or uintN -> bytesM conversion.
        const conversion = this.detectConversionType(sourceType, targetType);
        if (!conversion) {
            return;
        }

        // No rewrite is needed when the source and target sizes match.
        if (conversion.sourceSize === conversion.targetSize) {
            return;
        }

        // Insert the intermediate conversion.
        this.insertIntermediateConversion(node, arg, conversion, context);
    }

    /**
     * Process FunctionCall arguments by converting integer literals when the corresponding
     * parameter expects an address.
     */
    private processFunctionCallArguments(node: FunctionCall, context: ASTContext): void {
        // Process arguments for emits and normal function calls.
        const args = node.vArguments;
        
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            
            // Case 1: zero literal.
            if (this.isZeroLiteral(arg)) {
                if (this.isAddressExpectedForArgument(node, i)) {
                    const addressCall = this.createAddressZeroConversion(arg, context);
                    if (addressCall) {
                        args[i] = addressCall;
                        addressCall.parent = node;
                        console.log(`[APPLIED] BytesUintConversionUpgrader: function arg 0x0 → address(0)`);
                    }
                }
            }
            // Case 2: non-zero integer literal.
            else if (isNonZeroIntegerLiteral(arg)) {
                if (this.isAddressExpectedForArgument(node, i)) {
                    const addressCall = createAddressUint160Call(arg, context);
                    if (addressCall) {
                        args[i] = addressCall;
                        addressCall.parent = node;
                        console.log(`[APPLIED] BytesUintConversionUpgrader: function arg integer literal -> address(uint160())`);
                    }
                }
            }
        }
    }

    /**
     * Check whether the i-th argument of a FunctionCall is expected to be address-typed.
     */
    private isAddressExpectedForArgument(node: FunctionCall, argIndex: number): boolean {
        // Try to infer the expected type from vExpression.
        // For emit Event(...), inspect the event definition parameters.
        // For function calls, inspect the function definition parameters.
        
        const funcExpr = node.vExpression;
        
        // using-for library method calls need an argument index offset.
        // Example: _fromToken.asmApprove(_target, 0) is really
        // CheckedERC20.asmApprove(_fromToken, _target, 0)
        // args[0]=_target, args[1]=0, while params[0]=address, params[1]=address, params[2]=uint256
        // so args[1] maps to params[2], meaning paramIndex = argIndex + 1
        let paramOffset = 0;
        if (funcExpr instanceof MemberAccess) {
            const refDecl = (funcExpr as any).vReferencedDeclaration;
            if (refDecl && refDecl instanceof FunctionDefinition) {
                const parentDef = refDecl.parent;
                if (parentDef && parentDef instanceof ContractDefinition && parentDef.kind === ContractKind.Library) {
                    // using-for library calls have an implicit receiver as the first parameter.
                    paramOffset = 1;
                }
            }
        }
        
        // Look up the referenced function or event definition.
        let refId = (funcExpr as any).referencedDeclaration;
        
        // For .value() chains such as func.value(x)(...), funcExpr is the inner
        // FunctionCall representing .value(x), so walk inward.
        // funcExpr -> FunctionCall(.value(x)) -> MemberAccess(.value) -> MemberAccess(.trade)
        if ((!refId || refId <= 0) && funcExpr instanceof FunctionCall) {
            const innerExpr = funcExpr.vExpression;
            if (innerExpr instanceof MemberAccess) {
                // Get the MemberAccess inside .value.
                const innerInner = innerExpr.vExpression;
                if (innerInner instanceof MemberAccess) {
                    refId = (innerInner as any).referencedDeclaration;
                }
            }
        }
        
        if (refId && refId > 0) {
            // Resolve the definition node from context.
            const refNode = node.context?.locate(refId);
            if (refNode) {
                // Check parameters on the event or function definition.
                const params = (refNode as any).vParameters?.vParameters || (refNode as any).parameters?.parameters;
                const adjustedIndex = argIndex + paramOffset;
                if (params && params[adjustedIndex]) {
                    const paramType = params[adjustedIndex].typeString || params[adjustedIndex].typeName?.typeString;
                    return this.isAddressType(paramType);
                }
            }
        }
        
        // Fallback: if the argument typeString is int_const and the expected type
        // cannot be inferred from context, treat short 0x0-style hex literals as
        // likely address(0) intent.
        const arg = node.vArguments[argIndex];
        if (arg instanceof Literal && arg.value?.startsWith('0x')) {
            // Short hex literals such as 0x0 or 0x00... often mean address(0).
            const hexValue = arg.value.toLowerCase();
            if (hexValue === '0x0' || hexValue === '0x00' || /^0x0+$/.test(hexValue)) {
                return true;
            }
        }
        
        return false;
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
    * Get the source type name.
     */
    private getSourceTypeName(node: ASTNode): string | null {
        const typeStr = (node as any).typeString || '';
        
        // Primitive types like "bytes4" and "uint256".
        if (BYTES_SIZES[typeStr] || UINT_SIZES[typeStr] || INT_SIZES[typeStr]) {
            return typeStr;
        }

        // For FunctionCall nodes, inspect the conversion target type.
        if (node instanceof FunctionCall && node.kind === FunctionCallKind.TypeConversion) {
            return this.getTargetTypeName(node);
        }

        return typeStr || null;
    }

    /**
    * Detect the conversion type.
     */
    private detectConversionType(
        sourceType: string,
        targetType: string
    ): { kind: 'bytesToUint' | 'uintToBytes'; sourceSize: number; targetSize: number } | null {
        const sourceBytesSize = BYTES_SIZES[sourceType];
        const sourceUintSize = UINT_SIZES[sourceType] || INT_SIZES[sourceType];
        const targetBytesSize = BYTES_SIZES[targetType];
        const targetUintSize = UINT_SIZES[targetType] || INT_SIZES[targetType];

        // bytesN -> uintM
        if (sourceBytesSize && targetUintSize) {
            return {
                kind: 'bytesToUint',
                sourceSize: sourceBytesSize,
                targetSize: targetUintSize
            };
        }

        // uintN -> bytesM
        if (sourceUintSize && targetBytesSize) {
            return {
                kind: 'uintToBytes',
                sourceSize: sourceUintSize,
                targetSize: targetBytesSize
            };
        }

        return null;
    }

    /**
    * Insert an intermediate type conversion.
     */
    private insertIntermediateConversion(
        node: FunctionCall,
        arg: ASTNode,
        conversion: { kind: 'bytesToUint' | 'uintToBytes'; sourceSize: number; targetSize: number },
        context: ASTContext
    ): void {
        let intermediateType: string;

        if (conversion.kind === 'bytesToUint') {
            // bytesN -> uintM: first convert to uint(N*8).
            // Example: bytes4 (4 bytes) -> uint32 (4 bytes = 32 bits)
            intermediateType = `uint${conversion.sourceSize * 8}`;
        } else {
            // uintN -> bytesM: first convert to bytes(N).
            // Example: uint64 (8 bytes) -> bytes8 (8 bytes)
            intermediateType = `bytes${conversion.sourceSize}`;
        }

        // Create the intermediate conversion.
        const intermediateCall = this.createTypeConversion(intermediateType, arg, context);
        if (intermediateCall) {
            // Replace the original conversion argument.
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
                -1  // Built-in
            );
            context.register(typeIdentifier);

            // Create the type conversion FunctionCall.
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
            console.warn(`BytesUintConversionUpgrader: Failed to create intermediate conversion: ${e}`);
            return null;
        }
    }

    /**
     * Check whether the node is a 0 or 0x0 literal.
     */
    private isZeroLiteral(node: ASTNode): boolean {
        if (!(node instanceof Literal)) return false;
        
        const value = node.value;
        if (!value) return false;
        
        // Check 0, 0x0, 0x00, 0x000..., etc.
        if (value === '0') return true;
        if (/^0x0+$/i.test(value)) return true;
        
        return false;
    }

    /**
    * Check whether the type is address.
     */
    private isAddressType(typeStr: string | undefined): boolean {
        if (!typeStr) return false;
        return typeStr === 'address' || typeStr === 'address payable';
    }

    /**
    * Check whether the node is an integer literal.
     */
    private isIntLiteral(node: ASTNode): boolean {
        if (!(node instanceof Literal)) return false;
        return node.kind === LiteralKind.Number;
    }

    /**
    * Check whether the node is a bytes element access such as b[0].
     */
    private isBytesElementAccess(node: ASTNode): boolean {
        if (!(node instanceof IndexAccess)) return false;
        
        const baseType = node.vBaseExpression?.typeString;
        if (!baseType) return false;
        
        // bytes or string element access
        return baseType === 'bytes memory' || 
               baseType === 'bytes storage' ||
               baseType === 'bytes calldata' ||
               baseType === 'bytes' ||
               baseType === 'string memory' ||
               baseType === 'string storage' ||
               baseType === 'string';
    }

    /**
     * Check whether a Return statement is in an address-returning context.
     */
    private isAddressContext(node: Return): boolean {
        // Determine whether the return type is address.
        // As a simple heuristic, match when the expression typeString is int_const
        // and the parent function returns address.
        const expr = node.vExpression;
        if (!expr) return false;
        
        // If typeString is int_const, check the function return type.
        if (expr.typeString?.startsWith('int_const')) {
            // Walk up to the parent function.
            let parent = node.parent;
            while (parent) {
                if ((parent as any).vReturnParameters) {
                    const returnParams = (parent as any).vReturnParameters.vParameters;
                    if (returnParams && returnParams.length > 0) {
                        const returnType = returnParams[0].typeString;
                        return this.isAddressType(returnType);
                    }
                }
                parent = parent.parent;
            }
        }
        
        return false;
    }

    /**
        * Create an address(0) conversion.
     */
    private createAddressZeroConversion(zeroLiteral: ASTNode, context: ASTContext): FunctionCall | null {
        try {
            let nextId = context.lastId + 1;

            // Create a new Literal(0).
            const zeroLit = new Literal(
                nextId++,
                zeroLiteral.src || '0:0:0',
                'int_const 0',
                't_rational_0_by_1',
                LiteralKind.Number,
                '',  // hexValue
                '0'  // value
            );
            context.register(zeroLit);

            // Create the address identifier.
            const addressIdentifier = new Identifier(
                nextId++,
                zeroLiteral.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(addressIdentifier);

            // Create address(0).
            const addressCall = new FunctionCall(
                nextId++,
                zeroLiteral.src || '0:0:0',
                'address',
                't_address',
                FunctionCallKind.TypeConversion,
                addressIdentifier,
                [zeroLit]
            );
            
            zeroLit.parent = addressCall;
            addressIdentifier.parent = addressCall;
            context.register(addressCall);
            
            return addressCall;
        } catch (e) {
            console.warn(`BytesUintConversionUpgrader: Failed to create address(0): ${e}`);
            return null;
        }
    }

    /**
     * Create a uint8() conversion.
     */
    private createUint8Conversion(node: ASTNode, context: ASTContext): FunctionCall | null {
        return this.createTypeConversion('uint8', node, context);
    }

    /**
    * Check whether the type is bytesXX.
     */
    private isBytesType(typeName: string): boolean {
        if (!typeName) {
            return false;
        }
        // bytes1 through bytes32, plus dynamic bytes
        return /^bytes\d*$/.test(typeName);
    }
}
