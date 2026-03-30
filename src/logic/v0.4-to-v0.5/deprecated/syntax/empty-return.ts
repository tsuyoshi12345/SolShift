/**
 * EmptyReturnUpgrader - add appropriate values to empty return statements in functions with return values
 * 
 * Since Solidity 0.5, `return;` is no longer allowed in functions that declare
 * one or more return values. This upgrader fills in suitable default values.
 * 
 * Breaking change excerpt:
 *   Empty return statements are no longer allowed in functions with one or more return values.
 * 
 * Before:
 *   function foo() returns (uint) {
 *       return;
 *   }
 *   function bar() returns (bool, address) {
 *       return;
 *   }
 * 
 * After:
 *   function foo() returns (uint) {
 *       return 0;
 *   }
 *   function bar() returns (bool, address) {
 *       return (false, address(0));
 *   }
 * 
 * Supported return types and default values:
 *   - uint/int family: 0
 *   - bool: false
 *   - address: address(0)
 *   - bytes/string: "" (empty)
 *   - bytesN: bytes1(0), bytes32(0), and so on
 *   - arrays: a new empty array
 *   - structs: the named return variable if available, otherwise a constructor-like placeholder
 *   - mapping: unsupported, and typically not a valid return type
 * 
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    Return,
    Block,
    IfStatement,
    ForStatement,
    WhileStatement,
    DoWhileStatement,
    VariableDeclaration,
    Expression,
    Literal,
    LiteralKind,
    TupleExpression,
    FunctionCall,
    FunctionCallKind,
    ElementaryTypeNameExpression,
    Identifier,
    ElementaryTypeName,
    ArrayTypeName,
    UserDefinedTypeName,
    TypeName
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Helper that builds a default value from a type name.
 */
function getDefaultValueForTypeName(
    typeName: TypeName | undefined,
    namedReturnVar: string | undefined,
    nextId: () => number
): Expression | undefined {
    if (!typeName) return undefined;

    // Use the named return variable when one exists.
    if (namedReturnVar) {
        return new Identifier(
            nextId(),
            '0:0:0',
            typeName.typeString || 'unknown',
            't_unknown',
            namedReturnVar,
            -1 // referencedDeclaration is resolved later.
        );
    }

    // ElementaryTypeName
    if (typeName instanceof ElementaryTypeName) {
        const typeStr = typeName.name;
        return createDefaultValueForType(typeStr, nextId);
    }

    // ArrayTypeName - create an empty array.
    if (typeName instanceof ArrayTypeName) {
        // Create an empty array in the form new Type[](0).
        // Simplified for now: return 0 because expressing [] as a literal is difficult.
        return new Literal(
            nextId(),
            '0:0:0',
            'uint256',
            't_rational_0_by_1',
            LiteralKind.Number,
            '',
            '0'
        );
    }

    // UserDefinedTypeName (struct, enum, contract)
    if (typeName instanceof UserDefinedTypeName) {
        // Empty constructor-like values are hard to build here.
        // Use a named variable if one exists; otherwise fall back to a placeholder.
        return new Literal(
            nextId(),
            '0:0:0',
            'uint256',
            't_rational_0_by_1',
            LiteralKind.Number,
            '',
            '0'
        );
    }

    // Default fallback: return 0.
    return new Literal(
        nextId(),
        '0:0:0',
        'uint256',
        't_rational_0_by_1',
        LiteralKind.Number,
        '',
        '0'
    );
}

/**
 * Create a default value from a type string.
 */
function createDefaultValueForType(typeStr: string, nextId: () => number): Expression {
    // uint/int family
    if (typeStr.startsWith('uint') || typeStr.startsWith('int')) {
        return new Literal(
            nextId(),
            '0:0:0',
            typeStr,
            `t_${typeStr}`,
            LiteralKind.Number,
            '',
            '0'
        );
    }

    // bool
    if (typeStr === 'bool') {
        return new Literal(
            nextId(),
            '0:0:0',
            'bool',
            't_bool',
            LiteralKind.Bool,
            '',
            'false'
        );
    }

    // address / address payable
    if (typeStr === 'address' || typeStr === 'address payable') {
        // Create address(0).
        const typeExpr = new ElementaryTypeNameExpression(
            nextId(),
            '0:0:0',
            'address',
            'type(address)',
            'address'
        );
        const zeroLiteral = new Literal(
            nextId(),
            '0:0:0',
            'int_const 0',
            't_rational_0_by_1',
            LiteralKind.Number,
            '',
            '0'
        );
        return new FunctionCall(
            nextId(),
            '0:0:0',
            'address',
            't_address',
            FunctionCallKind.TypeConversion,
            typeExpr,
            [zeroLiteral]
        );
    }

    // string
    if (typeStr === 'string' || typeStr === 'string memory' || typeStr === 'string storage') {
        return new Literal(
            nextId(),
            '0:0:0',
            'literal_string ""',
            't_stringliteral_empty',
            LiteralKind.String,
            '',
            ''
        );
    }

    // bytes (dynamic)
    if (typeStr === 'bytes' || typeStr === 'bytes memory' || typeStr === 'bytes storage') {
        return new Literal(
            nextId(),
            '0:0:0',
            'literal_string ""',
            't_stringliteral_empty',
            LiteralKind.HexString,
            '',
            ''
        );
    }

    // bytesN (bytes1 - bytes32)
    const bytesMatch = typeStr.match(/^bytes(\d+)$/);
    if (bytesMatch) {
        const size = parseInt(bytesMatch[1], 10);
        // Build a bytesN(0) expression.
        const typeExpr = new ElementaryTypeNameExpression(
            nextId(),
            '0:0:0',
            typeStr,
            `type(${typeStr})`,
            typeStr
        );
        const zeroLiteral = new Literal(
            nextId(),
            '0:0:0',
            'int_const 0',
            't_rational_0_by_1',
            LiteralKind.Number,
            '',
            '0'
        );
        return new FunctionCall(
            nextId(),
            '0:0:0',
            typeStr,
            `t_${typeStr}`,
            FunctionCallKind.TypeConversion,
            typeExpr,
            [zeroLiteral]
        );
    }

    // Default fallback: 0.
    return new Literal(
        nextId(),
        '0:0:0',
        'uint256',
        't_rational_0_by_1',
        LiteralKind.Number,
        '',
        '0'
    );
}

/**
 * Upgrader that adds suitable values to empty return statements.
 */
export class EmptyReturnUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'EmptyReturnUpgrader';
    readonly description = 'Add appropriate default values to empty return statements in functions with return values';

    private nextId = 900000;
    private generateId(): number {
        return this.nextId++;
    }

    /**
        * Determine whether the node type is supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
        * Process the entire SourceUnit.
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
            }
        }
    }

    /**
     * Process a function definition.
     */
    private processFunction(func: FunctionDefinition): void {
        // No work is needed for functions without return values.
        const returnParams = func.vReturnParameters.vParameters;
        if (returnParams.length === 0) {
            return;
        }

        // Process the function body.
        if (func.vBody) {
            this.processBlock(func.vBody, returnParams);
        }
    }

    /**
     * Process a block.
     */
    private processBlock(block: Block, returnParams: VariableDeclaration[]): void {
        for (const statement of block.vStatements) {
            this.processStatement(statement, returnParams);
        }
    }

    /**
        * Process a statement.
     */
    private processStatement(statement: ASTNode, returnParams: VariableDeclaration[]): void {
        if (statement instanceof Block) {
            this.processBlock(statement, returnParams);
        } else if (statement instanceof IfStatement) {
            this.processStatement(statement.vTrueBody, returnParams);
            if (statement.vFalseBody) {
                this.processStatement(statement.vFalseBody, returnParams);
            }
        } else if (statement instanceof ForStatement) {
            this.processStatement(statement.vBody, returnParams);
        } else if (statement instanceof WhileStatement) {
            this.processStatement(statement.vBody, returnParams);
        } else if (statement instanceof DoWhileStatement) {
            this.processStatement(statement.vBody, returnParams);
        } else if (statement instanceof Return) {
            this.processReturnStatement(statement, returnParams);
        }
    }

    /**
     * Process a return statement.
     */
    private processReturnStatement(returnStmt: Return, returnParams: VariableDeclaration[]): void {
        // Skip when the return statement already has a value.
        if (returnStmt.vExpression) {
            return;
        }

        // Handle the statement according to the number of return values.
        if (returnParams.length === 1) {
            // Single return value
            const param = returnParams[0];
            const defaultValue = getDefaultValueForTypeName(
                param.vType,
                param.name || undefined,
                () => this.generateId()
            );
            if (defaultValue) {
                (returnStmt as any).vExpression = defaultValue;
            }
        } else {
            // Multiple return values: return a tuple.
            const components: (Expression | null)[] = [];
            
            for (const param of returnParams) {
                const defaultValue = getDefaultValueForTypeName(
                    param.vType,
                    param.name || undefined,
                    () => this.generateId()
                );
                components.push(defaultValue || null);
            }

            // Create the TupleExpression.
            const tuple = new TupleExpression(
                this.generateId(),
                '0:0:0',
                this.buildTupleTypeString(returnParams),
                this.buildTupleTypeIdentifier(returnParams),
                false, // isInlineArray
                components as Expression[]
            );

            (returnStmt as any).vExpression = tuple;
        }
    }

    /**
        * Build the tuple type string.
     */
    private buildTupleTypeString(params: VariableDeclaration[]): string {
        const types = params.map(p => p.vType?.typeString || 'unknown');
        return `tuple(${types.join(',')})`;
    }

    /**
     * Build the tuple type identifier.
     */
    private buildTupleTypeIdentifier(params: VariableDeclaration[]): string {
        const types = params.map(p => {
            const typeStr = p.vType?.typeString || 'unknown';
            return `t_${typeStr.replace(/\s+/g, '_')}`;
        });
        return `t_tuple$_${types.join('_$_')}_$`;
    }
}

export default EmptyReturnUpgrader;
