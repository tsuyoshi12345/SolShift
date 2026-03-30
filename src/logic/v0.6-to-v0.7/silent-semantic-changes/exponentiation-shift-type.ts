/**
 * ExponentiationShiftTypeUpgrader
 * 
 * v0.6 -> v0.7: type inference changes for exponentiation and shift operations
 * involving literals and non-literals
 * 
 * Change summary:
 * - Exponentiation and shift expressions with a literal on the left and a
 *   non-literal on the right, such as 1 << x or 2 ** x, are now evaluated
 *   using uint256 for non-negative literals or int256 for negative literals
 * - Previously the operation used the type of the shift amount or exponent,
 *   which could be misleading
 * 
 * Example:
 *   uint8 result = 2 ** x;      -> uint8 result = uint8(2 ** x);
 *   uint16 value = 1 << shift;  -> uint16 value = uint16(1 << shift);
 *   int8 signed = -1 << x;      -> int8 signed = int8(-1 << x);
 * 
 * Conversion rules:
 * 1. In an assignment or variable declaration, the right-hand side is an exponentiation (**) or shift (<<, >>)
 * 2. The left operand is a literal and the right operand is a non-literal, such as a variable
 * 3. The destination type is smaller than uint256/int256
 * 4. Wrap the whole expression in parentheses and add an explicit cast to the destination type
 */
import {
    ASTNode,
    ASTContext,
    Assignment,
    BinaryOperation,
    VariableDeclarationStatement,
    Literal,
    FunctionCall,
    FunctionCallKind,
    ElementaryTypeName,
    Identifier,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Target operators.
 */
const TARGET_OPERATORS = ['**', '<<', '>>'];

/**
 * Integer types other than uint256/int256 that require an explicit cast.
 */
const SMALLER_INT_TYPES = [
    'uint8', 'uint16', 'uint24', 'uint32', 'uint40', 'uint48', 'uint56', 'uint64',
    'uint72', 'uint80', 'uint88', 'uint96', 'uint104', 'uint112', 'uint120', 'uint128',
    'uint136', 'uint144', 'uint152', 'uint160', 'uint168', 'uint176', 'uint184', 'uint192',
    'uint200', 'uint208', 'uint216', 'uint224', 'uint232', 'uint240', 'uint248',
    'int8', 'int16', 'int24', 'int32', 'int40', 'int48', 'int56', 'int64',
    'int72', 'int80', 'int88', 'int96', 'int104', 'int112', 'int120', 'int128',
    'int136', 'int144', 'int152', 'int160', 'int168', 'int176', 'int184', 'int192',
    'int200', 'int208', 'int216', 'int224', 'int232', 'int240', 'int248'
];

/**
 * Determine whether a node is a literal.
 */
function isLiteral(node: ASTNode): node is Literal {
    return node instanceof Literal;
}

/**
 * Determine whether a node is non-literal, such as a variable reference.
 */
function isNonLiteral(node: ASTNode): boolean {
    return !isLiteral(node);
}

/**
 * Determine whether a BinaryOperation matches the target pattern.
 * Pattern: literal ** non-literal, literal << non-literal, literal >> non-literal.
 */
function isTargetBinaryOperation(node: BinaryOperation): boolean {
    if (!TARGET_OPERATORS.includes(node.operator)) {
        return false;
    }
    
    const leftExpr = node.vLeftExpression;
    const rightExpr = node.vRightExpression;
    
    // Left operand is a literal and right operand is a non-literal.
    return isLiteral(leftExpr) && isNonLiteral(rightExpr);
}

/**
 * Recursively check whether an expression contains a target BinaryOperation.
 */
function containsTargetOperation(expr: Expression): BinaryOperation | null {
    if (expr instanceof BinaryOperation && isTargetBinaryOperation(expr)) {
        return expr;
    }
    
    // Check nested expressions.
    if (expr instanceof BinaryOperation) {
        const leftResult = containsTargetOperation(expr.vLeftExpression);
        if (leftResult) return leftResult;
        const rightResult = containsTargetOperation(expr.vRightExpression);
        if (rightResult) return rightResult;
    }
    
    return null;
}

/**
 * Determine from a type name whether an explicit cast is needed.
 */
function needsCast(typeName: string | undefined): boolean {
    if (!typeName) return false;
    return SMALLER_INT_TYPES.includes(typeName);
}

/**
 * Check whether an expression is already casted.
 */
function isAlreadyCasted(expr: Expression): boolean {
    if (expr instanceof FunctionCall) {
        // Check whether this is a typeConversion FunctionCall.
        if ((expr as any).kind === 'typeConversion') {
            return true;
        }
        // A FunctionCall whose vExpression is ElementaryTypeName is also a cast.
        const funcExpr = expr.vExpression;
        if (funcExpr instanceof ElementaryTypeName) {
            return true;
        }
    }
    return false;
}

export class ExponentiationShiftTypeUpgrader extends BaseASTUpgrader<Assignment | VariableDeclarationStatement> {
    readonly name = 'ExponentiationShiftTypeUpgrader';
    readonly description = 'Add explicit type casts to exponentiation and shift operations involving literals and non-literals (2 ** x -> uint8(2 ** x))';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    isSupportedNode(node: ASTNode): node is Assignment | VariableDeclarationStatement {
        return node instanceof Assignment || node instanceof VariableDeclarationStatement;
    }

    process(node: Assignment | VariableDeclarationStatement, context: ASTContext): void {
        if (node instanceof Assignment) {
            this.processAssignment(node, context);
        } else if (node instanceof VariableDeclarationStatement) {
            this.processVariableDeclaration(node, context);
        }
    }

    /**
     * Process an assignment.
     */
    private processAssignment(node: Assignment, context: ASTContext): void {
        const rightExpr = node.vRightHandSide;
        
        // Skip expressions that are already casted.
        if (isAlreadyCasted(rightExpr)) {
            return;
        }
        
        // Check whether the expression contains a target BinaryOperation.
        const targetOp = containsTargetOperation(rightExpr);
        if (!targetOp) {
            return;
        }
        
        // Get the destination type.
        const leftExpr = node.vLeftHandSide;
        const targetType = (leftExpr as any).typeString;
        
        if (!needsCast(targetType)) {
            return;
        }
        
          // Add the cast.
        this.wrapWithCast(node, 'vRightHandSide', rightExpr, targetType, context);
    }

    /**
      * Process a variable declaration.
      */
    private processVariableDeclaration(node: VariableDeclarationStatement, context: ASTContext): void {
        const initialValue = node.vInitialValue;
        if (!initialValue) {
            return;
        }
        
        // Skip expressions that are already casted.
        if (isAlreadyCasted(initialValue)) {
            return;
        }
        
        // Check whether the expression contains a target BinaryOperation.
        const targetOp = containsTargetOperation(initialValue);
        if (!targetOp) {
            return;
        }
        
        // Get the declared variable type.
        const declarations = node.vDeclarations;
        if (declarations.length !== 1) {
            return; // Skip multi-variable declarations because they are more complex.
        }
        
        const decl = declarations[0];
        const typeName = decl.vType;
        
        if (!typeName || !(typeName instanceof ElementaryTypeName)) {
            return;
        }
        
        const targetType = typeName.name;
        
        if (!needsCast(targetType)) {
            return;
        }
        
          // Add the cast.
        this.wrapWithCast(node, 'vInitialValue', initialValue, targetType, context);
    }

    /**
      * Wrap an expression in a type cast.
      */
    private wrapWithCast(
        parentNode: ASTNode,
        propertyName: string,
        expr: Expression,
        targetType: string,
        context: ASTContext
    ): void {
        try {
            // Get a new ID.
            let nextId = (context as any).lastId + 1;
            
            // Create the type identifier (Identifier).
            // It is used as the FunctionCall vExpression.
            const typeIdentifier = new Identifier(
                nextId++,
                expr.src || '0:0:0',
                `type(${targetType})`,  // typeString
                undefined,               // typeIdentifier
                targetType,              // name (type name)
                -1                       // referencedDeclaration (-1 for built-in types)
            );
            (context as any).register(typeIdentifier);
            
            // Create the FunctionCall that represents the type cast.
            const castCall = new FunctionCall(
                nextId++,
                expr.src || '0:0:0',
                targetType,                      // typeString
                `t_${targetType}`,               // typeIdentifier
                FunctionCallKind.TypeConversion, // kind
                typeIdentifier,                  // vExpression (type name)
                [expr as any]                    // vArguments (expression being cast)
            );
            
            // Set parent-child relationships.
            (expr as any).parent = castCall;
            (typeIdentifier as any).parent = castCall;
            
            (context as any).register(castCall);
            
            // Update the parent node property.
            (parentNode as any)[propertyName] = castCall;
        } catch (e) {
            console.warn(`ExponentiationShiftTypeUpgrader: failed to create type-cast node: ${e}`);
        }
    }
}

// Registration in the registry is handled in registry.ts.
