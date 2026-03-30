/**
 * AbiEncodeLiteralUpgrader - add explicit casts to literal arguments passed to abi.encodePacked/encode
 * 
 * In Solidity 0.5, literals can no longer be used with abi.encodePacked
 * unless they are explicitly converted to a concrete type first.
 * 
 * Breaking change excerpt:
 *   Literals can no longer be used with `abi.encodePacked` without first
 *   being converted to an explicit type.
 * 
 * Before:
 *   abi.encodePacked(1)
 *   abi.encodePacked(0x5B38Da6a701c568545dCfcB03FcB875f56beddC4)
 *   abi.encode(100, "hello")
 * 
 * After:
 *   abi.encodePacked(uint256(1))
 *   abi.encodePacked(address(0x5B38Da6a701c568545dCfcB03FcB875f56beddC4))
 *   abi.encode(uint256(100), "hello")
 * 
 * Handled patterns:
 *   - Numeric literal -> uint256(literal)
 *   - Address literal (0x + 40 hex digits) -> address(literal)
 *   - Other hex literals -> bytes32(literal) or an appropriate fixed size
 *   - String literal -> unchanged (string supports implicit conversion)
 *   - Bool literal -> unchanged (bool supports implicit conversion)
 * 
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    FunctionCall,
    FunctionCallKind,
    MemberAccess,
    Identifier,
    Literal,
    LiteralKind,
    Expression,
    Block,
    IfStatement,
    ForStatement,
    WhileStatement,
    DoWhileStatement,
    ExpressionStatement,
    Return,
    VariableDeclarationStatement,
    VariableDeclaration,
    Assignment,
    BinaryOperation,
    UnaryOperation,
    TupleExpression,
    IndexAccess,
    Conditional,
    ElementaryTypeNameExpression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Check whether the value is an address literal.
 * 0x + 40 hexadecimal digits (20 bytes)
 */
function isAddressLiteral(value: string): boolean {
    if (!value) return false;
    // Starts with 0x and contains 40 hexadecimal digits.
    const addressRegex = /^0x[0-9a-fA-F]{40}$/;
    return addressRegex.test(value);
}

/**
 * Check whether the value is a hexadecimal literal.
 */
function isHexLiteral(value: string): boolean {
    if (!value) return false;
    return value.startsWith('0x') || value.startsWith('0X');
}

/**
 * Compute the byte length of a hexadecimal literal.
 */
function getHexByteLength(value: string): number {
    if (!value || !isHexLiteral(value)) return 0;
    // Length of the payload without the 0x prefix, divided by 2.
    const hexPart = value.slice(2);
    return Math.ceil(hexPart.length / 2);
}

/**
 * Upgrader that adds explicit type casts to literal arguments in abi.encodePacked/encode.
 */
export class AbiEncodeLiteralUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'AbiEncodeLiteralUpgrader';
    readonly description = 'Add explicit type casts to literal arguments in abi.encodePacked/encode';

    /**
     * Check whether the node type is supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process the full SourceUnit.
     */
    process(node: SourceUnit): void {
        for (const child of node.children) {
            if (child instanceof ContractDefinition) {
                this.processContract(child);
            }
        }
    }

    /**
     * Process definitions inside a contract.
     */
    private processContract(contract: ContractDefinition): void {
        for (const child of contract.children) {
            if (child instanceof FunctionDefinition) {
                this.processFunction(child);
            } else if (child instanceof VariableDeclaration) {
                if (child.vValue) {
                    this.processExpression(child.vValue);
                }
            }
        }
    }

    /**
     * Process a function definition.
     */
    private processFunction(func: FunctionDefinition): void {
        if (func.vBody) {
            this.processBlock(func.vBody);
        }
    }

    /**
     * Process a block.
     */
    private processBlock(block: Block): void {
        for (const statement of block.vStatements) {
            this.processStatement(statement);
        }
    }

    /**
     * Process a statement.
     */
    private processStatement(statement: ASTNode): void {
        if (statement instanceof Block) {
            this.processBlock(statement);
        } else if (statement instanceof IfStatement) {
            this.processExpression(statement.vCondition);
            this.processStatement(statement.vTrueBody);
            if (statement.vFalseBody) {
                this.processStatement(statement.vFalseBody);
            }
        } else if (statement instanceof ForStatement) {
            if (statement.vInitializationExpression) {
                this.processStatement(statement.vInitializationExpression);
            }
            if (statement.vCondition) {
                this.processExpression(statement.vCondition);
            }
            if (statement.vLoopExpression) {
                this.processStatement(statement.vLoopExpression);
            }
            this.processStatement(statement.vBody);
        } else if (statement instanceof WhileStatement) {
            this.processExpression(statement.vCondition);
            this.processStatement(statement.vBody);
        } else if (statement instanceof DoWhileStatement) {
            this.processStatement(statement.vBody);
            this.processExpression(statement.vCondition);
        } else if (statement instanceof ExpressionStatement) {
            this.processExpression(statement.vExpression);
        } else if (statement instanceof Return) {
            if (statement.vExpression) {
                this.processExpression(statement.vExpression);
            }
        } else if (statement instanceof VariableDeclarationStatement) {
            if (statement.vInitialValue) {
                this.processExpression(statement.vInitialValue);
            }
        }
    }

    /**
     * Process an expression.
     */
    private processExpression(expr: Expression): void {
        if (expr instanceof FunctionCall) {
            this.processFunctionCall(expr);
        } else if (expr instanceof BinaryOperation) {
            this.processExpression(expr.vLeftExpression);
            this.processExpression(expr.vRightExpression);
        } else if (expr instanceof UnaryOperation) {
            this.processExpression(expr.vSubExpression);
        } else if (expr instanceof TupleExpression) {
            for (const comp of expr.vOriginalComponents) {
                if (comp) {
                    this.processExpression(comp);
                }
            }
        } else if (expr instanceof IndexAccess) {
            if (expr.vBaseExpression) {
                this.processExpression(expr.vBaseExpression);
            }
            if (expr.vIndexExpression) {
                this.processExpression(expr.vIndexExpression);
            }
        } else if (expr instanceof MemberAccess) {
            this.processExpression(expr.vExpression);
        } else if (expr instanceof Conditional) {
            this.processExpression(expr.vCondition);
            this.processExpression(expr.vTrueExpression);
            this.processExpression(expr.vFalseExpression);
        } else if (expr instanceof Assignment) {
            this.processExpression(expr.vLeftHandSide);
            this.processExpression(expr.vRightHandSide);
        }
    }

    /**
     * Process a function call.
     */
    private processFunctionCall(call: FunctionCall): void {
        // Recursively process arguments first.
        for (const arg of call.vArguments) {
            this.processExpression(arg);
        }

        // Check whether this is abi.encodePacked or abi.encode.
        if (!this.isAbiEncodeCall(call)) {
            return;
        }

        // Add an explicit cast to each literal argument when required.
        const args = call.vArguments;
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            if (arg instanceof Literal && this.needsTypeCast(arg)) {
                this.wrapLiteralWithTypeCast(call, i, arg);
            }
        }
    }

    /**
     * Check whether the call targets abi.encode or abi.encodePacked.
     */
    private isAbiEncodeCall(call: FunctionCall): boolean {
        const expr = call.vExpression;
        
        if (expr instanceof MemberAccess) {
            const memberName = expr.memberName;
            const baseExpr = expr.vExpression;
            
            // abi.encodePacked, abi.encode, abi.encodeWithSelector, abi.encodeWithSignature
            if (baseExpr instanceof Identifier && baseExpr.name === 'abi') {
                return ['encodePacked', 'encode', 'encodeWithSelector', 'encodeWithSignature'].includes(memberName);
            }
        }
        
        return false;
    }

    /**
     * Check whether a literal requires an explicit cast.
     */
    private needsTypeCast(literal: Literal): boolean {
        const kind = literal.kind;
        
        // Numeric literals always require an explicit cast.
        if (kind === LiteralKind.Number) {
            return true;
        }
        
        // Hex string literals may require an explicit cast.
        if (kind === LiteralKind.HexString) {
            return true;
        }
        
        // String and bool literals can stay as they are.
        // string and bool still support implicit conversion here.
        if (kind === LiteralKind.String || kind === LiteralKind.Bool) {
            return false;
        }
        
        return false;
    }

    /**
     * Wrap a literal with the appropriate type cast.
     */
    private wrapLiteralWithTypeCast(call: FunctionCall, index: number, literal: Literal): void {
        const value = literal.value;
        const hexValue = literal.hexValue;
        
        let typeName: string;
        
        // Detect address literals.
        if (value && isAddressLiteral(value)) {
            typeName = 'address';
        } else if (hexValue && isAddressLiteral('0x' + hexValue)) {
            typeName = 'address';
        } else if (literal.kind === LiteralKind.HexString) {
            // Use a fixed bytes type sized to the literal payload.
            const byteLength = hexValue ? hexValue.length / 2 : 0;
            if (byteLength <= 32) {
                typeName = `bytes${byteLength}`;
            } else {
                typeName = 'bytes';
            }
        } else if (value && isHexLiteral(value)) {
            // 0x... hexadecimal literal.
            const byteLength = getHexByteLength(value);
            if (byteLength === 20) {
                typeName = 'address';
            } else if (byteLength <= 32) {
                // Use uint256 when it should be treated as a numeric value.
                typeName = 'uint256';
            } else {
                typeName = 'bytes32';
            }
        } else {
            // Regular numeric literal.
            typeName = 'uint256';
        }

        // Create the type-cast FunctionCall.
        this.createTypeCastWrapper(call, index, literal, typeName);
    }

    /**
     * Create a wrapper FunctionCall that casts the literal to the target type.
     */
    private createTypeCastWrapper(
        parentCall: FunctionCall,
        argIndex: number,
        literal: Literal,
        typeName: string
    ): void {
        // Create the ElementaryTypeNameExpression used by the type conversion.
        const typeExpr = new ElementaryTypeNameExpression(
            this.generateId(),
            '0:0:0',
            typeName,
            `type(${typeName})`,
            typeName
        );

        // Create the FunctionCall for the type conversion.
        const typeCastCall = new FunctionCall(
            this.generateId(),
            '0:0:0',
            typeName,
            `t_${typeName.replace(/[^a-zA-Z0-9]/g, '_')}`,
            FunctionCallKind.TypeConversion,
            typeExpr,
            [literal]
        );

        // Update the parent call argument list.
        (parentCall.vArguments as any)[argIndex] = typeCastCall;
    }

    /**
     * Generate a unique ID.
     */
    private nextId = 900000;
    private generateId(): number {
        return this.nextId++;
    }
}

export default AbiEncodeLiteralUpgrader;
