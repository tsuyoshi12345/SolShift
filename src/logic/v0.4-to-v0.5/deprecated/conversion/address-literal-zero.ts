/**
 * Upgrader that fixes implicit conversions from integer and hex literals to address.
 *
 * Solidity 0.5.0 breaking change:
 *   Implicit conversions from integer literals such as 0, 0x0, 0xdead, or 9000000000
 *   to address are disallowed.
 *
 * Conversion rules:
 *   - Zero literals (0, 0x0): address(0)
 *   - Non-zero literals (0xdead, 9000000000, etc.): address(uint160(x))
 *
 * Target patterns:
 *   1. State variable initializers:
 *      address public creator = 0x0;        → address public creator = address(0);
 *      address public fund = 9000000000;    → address public fund = address(uint160(9000000000));
 *   2. Mapping index access:
 *      balances[0x0]  → balances[address(0)]
 *      balances[0xb1] → balances[address(uint160(0xb1))]
 *   3. Ternary expression branches:
 *      _revokable ? msg.sender : 0      → _revokable ? msg.sender : address(0)
 *      _flag ? 0xdead : msg.sender      → _flag ? address(uint160(0xdead)) : msg.sender
 *   4. Modifier/base-constructor arguments:
 *      Parent(0x0, ...) → Parent(address(0), ...)
 *   5. Inside return tuples:
 *      return (false, 0); → return (false, address(0));
 *      (when the return type is (bool, address))
 *
 * Note: local variable declarations (VariableDeclarationStatement), assignments,
 * return statements, comparisons, and function-call arguments are already handled by
 * BytesUintConversionUpgrader. This upgrader fills in the remaining contexts.
 *
 * Background:
 *   Because address is equivalent to bytes20, the restrictions on converting
 *   literals to bytes also apply to address.
 *
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    SourceUnit,
    VariableDeclaration,
    IndexAccess,
    Conditional,
    Literal,
    LiteralKind,
    FunctionCall,
    FunctionCallKind,
    FunctionDefinition,
    Identifier,
    ModifierInvocation,
    Return,
    TupleExpression,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Check whether a node is the literal 0 or 0x0.
 */
export function isZeroLiteral(node: ASTNode): node is Literal {
    if (!(node instanceof Literal)) return false;

    const value = node.value;
    if (!value) return false;

    // Match 0, 0x0, 0x00, 0x000..., and similar forms.
    if (value === '0') return true;
    if (/^0x0+$/i.test(value)) return true;

    return false;
}

/**
 * Check whether a type is address.
 */
export function isAddressType(typeStr: string | undefined): boolean {
    if (!typeStr) return false;
    return typeStr === 'address' || typeStr === 'address payable';
}

/**
 * Extract the key type from a mapping typeString.
 * Example: "mapping(address => uint256)" → "address"
 * Example: "mapping(address payable => uint256)" → "address payable"
 */
export function extractMappingKeyType(typeStr: string): string | null {
    if (!typeStr) return null;
    // Extract the key type from mapping(KeyType => ValueType).
    const match = typeStr.match(/^mapping\(\s*([^=>\s]+(?:\s+payable)?)\s*=>/);
    if (match) {
        return match[1].trim();
    }
    return null;
}

/**
 * Check whether a node is a non-zero integer literal used in an address context.
 * Examples include 0xdead, 0xb1, 9000000000, and
 * 0x0090528aeb3a2b736b780fd1b6c478bb7e1d643170.
 *
 * Zero literals (0, 0x0, etc.) are excluded because they are handled by isZeroLiteral.
 * Valid address literals (exactly 20 bytes = 40 hex digits) are also excluded because
 * solc recognizes them directly as address literals.
 */
export function isNonZeroIntegerLiteral(node: ASTNode): node is Literal {
    if (!(node instanceof Literal)) return false;
    if (node.kind !== LiteralKind.Number) return false;

    const value = node.value;
    if (!value) return false;

    // Exclude zero literals, which are handled by isZeroLiteral.
    if (value === '0') return false;
    if (/^0x0+$/i.test(value)) return false;

    // Hex literals.
    if (/^0x[0-9a-fA-F]+$/i.test(value)) {
        const hexDigits = value.slice(2);
        // Exactly 40 digits (20 bytes) is a valid address literal, so skip it.
        // solc already recognizes it as address directly.
        if (hexDigits.length === 40) return false;
        return true;
    }

    // Decimal literals.
    if (/^\d+$/.test(value)) {
        return true;
    }

    return false;
}

/**
 * Create a FunctionCall node for address(uint160(x)).
 * Used when converting non-zero integer literals to address.
 *
 * Since Solidity 0.5 disallows implicit int → address conversions,
 * an explicit cast through uint160 is required.
 */
export function createAddressUint160Call(
    originalNode: ASTNode,
    context: ASTContext
): FunctionCall | null {
    try {
        let nextId = context.lastId + 1;

        // Create uint160(originalNode).
        const uint160Identifier = new Identifier(
            nextId++,
            originalNode.src || '0:0:0',
            'type(uint160)',
            undefined,
            'uint160',
            -1
        );
        context.register(uint160Identifier);

        const uint160Call = new FunctionCall(
            nextId++,
            originalNode.src || '0:0:0',
            'uint160',
            't_uint160',
            FunctionCallKind.TypeConversion,
            uint160Identifier,
            [originalNode as any]
        );
        (originalNode as any).parent = uint160Call;
        uint160Identifier.parent = uint160Call;
        context.register(uint160Call);

        // Create address(uint160(originalNode)).
        const addressIdentifier = new Identifier(
            nextId++,
            originalNode.src || '0:0:0',
            'type(address)',
            undefined,
            'address',
            -1
        );
        context.register(addressIdentifier);

        const addressCall = new FunctionCall(
            nextId++,
            originalNode.src || '0:0:0',
            'address',
            't_address',
            FunctionCallKind.TypeConversion,
            addressIdentifier,
            [uint160Call]
        );
        uint160Call.parent = addressCall;
        addressIdentifier.parent = addressCall;
        context.register(addressCall);

        return addressCall;
    } catch (e) {
        console.warn(`AddressLiteralZeroUpgrader: Failed to create address(uint160()): ${e}`);
        return null;
    }
}

/**
 * Create a FunctionCall node for address(0).
 */
export function createAddressZeroCall(
    originalNode: ASTNode,
    context: ASTContext
): FunctionCall | null {
    try {
        let nextId = context.lastId + 1;

        // Create a new Literal(0).
        const zeroLit = new Literal(
            nextId++,
            originalNode.src || '0:0:0',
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
            originalNode.src || '0:0:0',
            'type(address)',
            undefined,
            'address',
            -1
        );
        context.register(addressIdentifier);

        // Create address(0).
        const addressCall = new FunctionCall(
            nextId++,
            originalNode.src || '0:0:0',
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
        console.warn(`AddressLiteralZeroUpgrader: Failed to create address(0): ${e}`);
        return null;
    }
}

export class AddressLiteralZeroUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'AddressLiteralZeroUpgrader';
    readonly description =
        'Fix implicit address conversions from 0x0/0 literals by using address(0)';

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        let convertedCount = 0;

        const processNode = (node: ASTNode): void => {
            // Pattern 1: state variable initializers.
            if (node instanceof VariableDeclaration) {
                if (this.processStateVariable(node, context)) {
                    convertedCount++;
                }
            }

            // Pattern 2: mapping index access.
            if (node instanceof IndexAccess) {
                if (this.processIndexAccess(node, context)) {
                    convertedCount++;
                }
            }

            // Pattern 3: ternary expressions.
            if (node instanceof Conditional) {
                convertedCount += this.processConditional(node, context);
            }

            // Pattern 4: modifier or base-constructor arguments.
            if (node instanceof ModifierInvocation) {
                convertedCount += this.processModifierInvocation(node, context);
            }

            // Pattern 5: 0 inside return tuples → address(0).
            if (node instanceof Return) {
                convertedCount += this.processReturnTuple(node, context);
            }

            // Process child nodes recursively.
            for (const child of node.children) {
                if (child) {
                    processNode(child);
                }
            }
        };

        processNode(sourceUnit);

        if (convertedCount > 0) {
            console.log(
                `[APPLIED] AddressLiteralZeroUpgrader: Fixed implicit literal-to-address conversions (${convertedCount} sites)`
            );
        }
    }

    /**
     * Process state variable initializers.
     * address public creator = 0x0;         → address public creator = address(0);
     * address public fund = 9000000000;     → address public fund = address(uint160(9000000000));
     * address public token = 0x0090528...; → address public token = address(uint160(0x0090528...));
     */
    private processStateVariable(
        node: VariableDeclaration,
        context: ASTContext
    ): boolean {
        // Skip if there is no initializer.
        if (!node.vValue) return false;

        // Skip unless the variable type is address.
        if (!isAddressType(node.typeString)) return false;

        // Case 1: zero literal → address(0)
        if (isZeroLiteral(node.vValue)) {
            const addressCall = createAddressZeroCall(node.vValue, context);
            if (!addressCall) return false;

            (node as any).vValue = addressCall;
            addressCall.parent = node;

            console.log(
                `[APPLIED] AddressLiteralZeroUpgrader: Converted initializer of state variable ${node.name} to address(0)`
            );
            return true;
        }

        // Case 2: non-zero integer literal → address(uint160(x))
        if (isNonZeroIntegerLiteral(node.vValue)) {
            const addressCall = createAddressUint160Call(node.vValue, context);
            if (!addressCall) return false;

            (node as any).vValue = addressCall;
            addressCall.parent = node;

            console.log(
                `[APPLIED] AddressLiteralZeroUpgrader: Converted initializer ${(node.vValue as any)?.value || '?'} of state variable ${node.name} to address(uint160())`
            );
            return true;
        }

        return false;
    }

    /**
        * Process mapping index access.
     * balances[0x0]  → balances[address(0)]
     * balances[0xb1] → balances[address(uint160(0xb1))]
     */
    private processIndexAccess(
        node: IndexAccess,
        context: ASTContext
    ): boolean {
        // Skip if there is no index expression.
        if (!node.vIndexExpression) return false;

        // Determine the mapping key type from the base expression type.
        const baseTypeStr = node.vBaseExpression?.typeString || '';
        const keyType = extractMappingKeyType(baseTypeStr);

        if (!keyType || !isAddressType(keyType)) return false;

        // Case 1: zero literal → address(0)
        if (isZeroLiteral(node.vIndexExpression)) {
            const addressCall = createAddressZeroCall(node.vIndexExpression, context);
            if (!addressCall) return false;

            (node as any).vIndexExpression = addressCall;
            addressCall.parent = node;

            console.log(
                `[APPLIED] AddressLiteralZeroUpgrader: Converted IndexAccess key to address(0)`
            );
            return true;
        }

        // Case 2: non-zero integer literal → address(uint160(x))
        if (isNonZeroIntegerLiteral(node.vIndexExpression)) {
            const addressCall = createAddressUint160Call(node.vIndexExpression, context);
            if (!addressCall) return false;

            (node as any).vIndexExpression = addressCall;
            addressCall.parent = node;

            console.log(
                `[APPLIED] AddressLiteralZeroUpgrader: Converted IndexAccess key ${(node.vIndexExpression as any)?.value || '?'} to address(uint160())`
            );
            return true;
        }

        return false;
    }

    /**
        * Process ternary expressions.
     * _revokable ? msg.sender : 0       → _revokable ? msg.sender : address(0)
     * _flag ? 0xdead : msg.sender       → _flag ? address(uint160(0xdead)) : msg.sender
     */
    private processConditional(
        node: Conditional,
        context: ASTContext
    ): number {
        let count = 0;

        // Only handle conditionals whose result type is address.
        if (!isAddressType(node.typeString)) return 0;

        // Process the true branch.
        if (isZeroLiteral(node.vTrueExpression)) {
            const addressCall = createAddressZeroCall(node.vTrueExpression, context);
            if (addressCall) {
                (node as any).vTrueExpression = addressCall;
                addressCall.parent = node;
                count++;
                console.log(
                    `[APPLIED] AddressLiteralZeroUpgrader: Converted true branch of ternary expression to address(0)`
                );
            }
        } else if (isNonZeroIntegerLiteral(node.vTrueExpression)) {
            const addressCall = createAddressUint160Call(node.vTrueExpression, context);
            if (addressCall) {
                (node as any).vTrueExpression = addressCall;
                addressCall.parent = node;
                count++;
                console.log(
                    `[APPLIED] AddressLiteralZeroUpgrader: Converted true branch ${(node.vTrueExpression as any)?.value || '?'} of ternary expression to address(uint160())`
                );
            }
        }

        // Process the false branch.
        if (isZeroLiteral(node.vFalseExpression)) {
            const addressCall = createAddressZeroCall(node.vFalseExpression, context);
            if (addressCall) {
                (node as any).vFalseExpression = addressCall;
                addressCall.parent = node;
                count++;
                console.log(
                    `[APPLIED] AddressLiteralZeroUpgrader: Converted false branch of ternary expression to address(0)`
                );
            }
        } else if (isNonZeroIntegerLiteral(node.vFalseExpression)) {
            const addressCall = createAddressUint160Call(node.vFalseExpression, context);
            if (addressCall) {
                (node as any).vFalseExpression = addressCall;
                addressCall.parent = node;
                count++;
                console.log(
                    `[APPLIED] AddressLiteralZeroUpgrader: Converted false branch ${(node.vFalseExpression as any)?.value || '?'} of ternary expression to address(uint160())`
                );
            }
        }

        return count;
    }

    /**
        * Process modifier and base-constructor arguments.
     * Parent(0x0, ...) → Parent(address(0), ...)
     * Parent(0xdead, ...) → Parent(address(uint160(0xdead)), ...)
     */
    private processModifierInvocation(
        node: ModifierInvocation,
        context: ASTContext
    ): number {
        let count = 0;
        const args = node.vArguments;

        for (let i = 0; i < args.length; i++) {
            // Check whether this argument position expects an address.
            if (!this.isAddressExpectedForModifierArg(node, i)) continue;

            if (isZeroLiteral(args[i])) {
                const addressCall = createAddressZeroCall(args[i], context);
                if (addressCall) {
                    args[i] = addressCall;
                    addressCall.parent = node;
                    count++;
                    console.log(
                        `[APPLIED] AddressLiteralZeroUpgrader: Converted ModifierInvocation argument to address(0)`
                    );
                }
            } else if (isNonZeroIntegerLiteral(args[i])) {
                const addressCall = createAddressUint160Call(args[i], context);
                if (addressCall) {
                    args[i] = addressCall;
                    addressCall.parent = node;
                    count++;
                    console.log(
                        `[APPLIED] AddressLiteralZeroUpgrader: Converted ModifierInvocation argument ${(args[i] as any)?.value || '?'} to address(uint160())`
                    );
                }
            }
        }

        return count;
    }

    /**
     * Convert zero literals inside a return tuple to address(0).
     * return (false, 0) → return (false, address(0))
     * Match against the enclosing function's return types to identify address positions.
     */
    private processReturnTuple(
        node: Return,
        context: ASTContext
    ): number {
        // Skip if there is no return value.
        if (!node.vExpression) return 0;

        // Find the enclosing function so return parameter types can be inspected.
        const fn = this.getEnclosingFunction(node);
        if (!fn) return 0;

        const returnParams = fn.vReturnParameters?.vParameters;
        if (!returnParams || returnParams.length === 0) return 0;

        // Case 1: TupleExpression — inspect each component.
        if (node.vExpression instanceof TupleExpression && !node.vExpression.isInlineArray) {
            return this.processReturnTupleExpression(node.vExpression, returnParams, context);
        }

        // Case 2: single return value whose type is address.
        if (returnParams.length === 1 && isAddressType(returnParams[0].typeString)) {
            if (isZeroLiteral(node.vExpression)) {
                const addressCall = createAddressZeroCall(node.vExpression, context);
                if (addressCall) {
                    (node as any).vExpression = addressCall;
                    addressCall.parent = node;
                    console.log(
                        `[APPLIED] AddressLiteralZeroUpgrader: Converted return value 0 to address(0)`
                    );
                    return 1;
                }
            } else if (isNonZeroIntegerLiteral(node.vExpression)) {
                const addressCall = createAddressUint160Call(node.vExpression, context);
                if (addressCall) {
                    (node as any).vExpression = addressCall;
                    addressCall.parent = node;
                    console.log(
                        `[APPLIED] AddressLiteralZeroUpgrader: Converted return integer literal to address(uint160())`
                    );
                    return 1;
                }
            }
        }

        return 0;
    }

    /**
     * Match TupleExpression components to return types and convert 0 values in address positions.
     */
    private processReturnTupleExpression(
        tuple: TupleExpression,
        returnParams: any[],
        context: ASTContext
    ): number {
        let count = 0;
        const components = tuple.vOriginalComponents;

        for (let i = 0; i < components.length; i++) {
            const comp = components[i];
            if (!comp) continue;

            // Check whether the matching return parameter is of type address.
            if (i < returnParams.length && isAddressType(returnParams[i].typeString)) {
                if (isZeroLiteral(comp)) {
                    const addressCall = createAddressZeroCall(comp, context);
                    if (addressCall) {
                        components[i] = addressCall;
                        addressCall.parent = tuple;
                        count++;
                        console.log(
                            `[APPLIED] AddressLiteralZeroUpgrader: Converted return tuple element [${i}] from 0 to address(0)`
                        );
                    }
                } else if (isNonZeroIntegerLiteral(comp)) {
                    const addressCall = createAddressUint160Call(comp, context);
                    if (addressCall) {
                        components[i] = addressCall;
                        addressCall.parent = tuple;
                        count++;
                        console.log(
                            `[APPLIED] AddressLiteralZeroUpgrader: Converted integer literal in return tuple element [${i}] to address(uint160())`
                        );
                    }
                }
            }

            // Also handle nested TupleExpressions.
            if (comp instanceof TupleExpression && !comp.isInlineArray) {
                count += this.processReturnTupleExpression(comp, returnParams, context);
            }
        }

        return count;
    }

    /**
        * Get the enclosing FunctionDefinition for a node.
     */
    private getEnclosingFunction(node: ASTNode): FunctionDefinition | null {
        let current: ASTNode | undefined = node;
        while (current) {
            if (current instanceof FunctionDefinition) {
                return current;
            }
            current = current.parent;
        }
        return null;
    }

    /**
     * Check whether argument i of a ModifierInvocation expects an address type.
     *
     * ModifierDefinition: inspect parameter types directly
     * ContractDefinition (base-constructor call): inspect constructor parameter types
     */
    private isAddressExpectedForModifierArg(
        node: ModifierInvocation,
        argIndex: number
    ): boolean {
        try {
            const target = node.vModifier;

            // Case 1: ModifierDefinition — inspect parameters directly.
            const params = (target as any).vParameters?.vParameters;
            if (params && params[argIndex]) {
                return isAddressType(params[argIndex].typeString);
            }

            // Case 2: ContractDefinition (base-constructor call)
            // Find the contract constructor and inspect parameter types.
            const functions = (target as any).vFunctions;
            if (functions) {
                const ctor = functions.find(
                    (f: any) => f.isConstructor || f.kind === 'constructor'
                );
                if (ctor) {
                    const ctorParams = ctor.vParameters?.vParameters;
                    if (ctorParams && ctorParams[argIndex]) {
                        return isAddressType(ctorParams[argIndex].typeString);
                    }
                }
            }
        } catch {
            // Skip if reference resolution fails.
        }

        return false;
    }
}
