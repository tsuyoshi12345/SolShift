/**
 * CallPaddingUpgrader - Handles argument padding changes for .call(),
 * .delegatecall(), and .staticcall().
 *
 * In Solidity 0.5, padding was removed when a single bytes parameter is passed
 * to .call(), .delegatecall(), or .staticcall().
 *
 * Original breaking change:
 *   The functions .call(), .delegatecall(), and .staticcall() no longer pad a
 *   single bytes parameter.
 *
 * This upgrader rewrites old-style calls into forms that use abi.encode*.
 *
 * Conversion patterns:
 * A: The first argument is a function signature string, e.g. "func(uint)"
 *    -> abi.encodeWithSignature("func(uint)", arg2, ...)
 *
 * B: The first argument is a 4-byte selector, e.g. bytes4(keccak256(...))
 *    -> abi.encodeWithSelector(selector, arg2, ...)
 *
 * C: There is only one argument and padding is required
 *    -> abi.encode(arg1)
 *
 * D: There are multiple arguments but no signature string
 *    -> abi.encode(arg1, arg2, ...)
 *
 * Example conversions:
 *   // Before
 *   addr.call(bytes4(keccak256("transfer(address,uint256)")), to, amount);
 *   addr.call("transfer(address,uint256)", to, amount);
 *   addr.call(data);
 *
 *   // After
 *   addr.call(abi.encodeWithSelector(bytes4(keccak256("transfer(address,uint256)")), to, amount));
 *   addr.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
 *   addr.call(abi.encode(data));
 *
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    FunctionCall,
    MemberAccess,
    Identifier,
    Literal,
    LiteralKind,
    Expression,
    FunctionCallKind,
    TupleExpression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Argument pattern kinds.
 */
enum ArgumentPattern {
    /** A: Function signature string. */
    SIGNATURE_STRING = 'signature',
    /** B: 4-byte selector. */
    SELECTOR = 'selector',
    /** C: Single argument that needs encoding. */
    SINGLE_ENCODE = 'single',
    /** D: Multiple arguments without a signature string. */
    MULTI_ENCODE = 'multi',
    /** No conversion needed because abi.encode* is already used. */
    ALREADY_ENCODED = 'already',
    /** Could not classify the pattern. */
    UNKNOWN = 'unknown'
}

export class CallPaddingUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'CallPaddingUpgrader';
    readonly description = 'Handle argument padding changes for .call/.delegatecall/.staticcall';

    private nextIdCounter: number = 0;
    private context: ASTContext | null = null;
    private processedCalls: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(node: SourceUnit, context: ASTContext): void {
        this.nextIdCounter = context.lastId + 1;
        this.context = context;
        this.processedCalls.clear();
        
        // Process all contracts.
        for (const contract of node.vContracts) {
            this.processContract(contract);
        }
        
        // Process free functions as well.
        for (const func of node.vFunctions) {
            if (func.vBody) {
                this.processFunction(func);
            }
        }
    }

    private getNextId(): number {
        return this.nextIdCounter++;
    }

    /**
     * Process all functions inside a contract.
     */
    private processContract(contract: ContractDefinition): void {
        for (const func of contract.vFunctions) {
            this.processFunction(func);
        }
        
        // Process modifiers as well.
        for (const modifier of contract.vModifiers) {
            if (modifier.vBody) {
                this.processStatements(modifier.vBody.vStatements);
            }
        }
    }

    /**
    * Process a function body.
     */
    private processFunction(func: FunctionDefinition): void {
        if (func.vBody) {
            this.processStatements(func.vBody.vStatements);
        }
    }

    /**
    * Process a list of statements.
     */
    private processStatements(statements: readonly ASTNode[]): void {
        for (const stmt of statements) {
            this.processNode(stmt);
        }
    }

    /**
     * Process nodes recursively.
     */
    private processNode(node: ASTNode): void {
        // Check FunctionCall nodes.
        if (node instanceof FunctionCall) {
            this.processFunctionCall(node);
        }
        
        // Process child nodes recursively.
        for (const child of node.children) {
            this.processNode(child);
        }
    }

    /**
     * Process a FunctionCall.
     */
    private processFunctionCall(call: FunctionCall): void {
        // Skip calls already processed.
        if (this.processedCalls.has(call.id)) {
            return;
        }
        
        // Check whether this is .call, .delegatecall, or .staticcall.
        if (!this.isLowLevelCall(call)) {
            return;
        }
        
        const args = call.vArguments;
        
        // Skip calls without arguments.
        if (args.length === 0) {
            return;
        }
        
        // Determine the argument pattern.
        const pattern = this.detectArgumentPattern(args);
        
        // Skip when no conversion is needed or the pattern is unknown.
        if (pattern === ArgumentPattern.ALREADY_ENCODED || pattern === ArgumentPattern.UNKNOWN) {
            return;
        }
        
        // Transform according to the detected pattern.
        this.transformCall(call, pattern);
        this.processedCalls.add(call.id);
    }

    /**
    * Check whether this is a low-level call (.call, .delegatecall, .staticcall).
     */
    private isLowLevelCall(call: FunctionCall): boolean {
        const expr = call.vExpression;
        
        if (!(expr instanceof MemberAccess)) {
            return false;
        }
        
        const memberName = expr.memberName;
        return memberName === 'call' || memberName === 'delegatecall' || memberName === 'staticcall';
    }

    /**
    * Determine the argument pattern.
     */
    private detectArgumentPattern(args: readonly Expression[]): ArgumentPattern {
        if (args.length === 0) {
            return ArgumentPattern.UNKNOWN;
        }
        
        const firstArg = args[0];
        
        // Already uses abi.encode*.
        if (this.isAbiEncodeCall(firstArg)) {
            return ArgumentPattern.ALREADY_ENCODED;
        }
        
        // Pattern A: function signature string.
        if (this.isFunctionSignatureString(firstArg)) {
            return ArgumentPattern.SIGNATURE_STRING;
        }
        
        // Pattern B: 4-byte selector.
        if (this.isBytes4Selector(firstArg)) {
            return ArgumentPattern.SELECTOR;
        }
        
        // Pattern C: single argument.
        if (args.length === 1) {
            // For bytes values, it may already be encoded.
            if (this.isBytesType(firstArg)) {
                // Do not rewrite variable references or function return values.
                if (firstArg instanceof Identifier) {
                    return ArgumentPattern.UNKNOWN;
                }
                // Literals and similar cases may still need encoding.
                return ArgumentPattern.SINGLE_ENCODE;
            }
            return ArgumentPattern.SINGLE_ENCODE;
        }
        
        // Pattern D: multiple arguments.
        return ArgumentPattern.MULTI_ENCODE;
    }

    /**
    * Check whether the expression is an abi.encode* call.
     */
    private isAbiEncodeCall(expr: Expression): boolean {
        if (!(expr instanceof FunctionCall)) {
            return false;
        }
        
        const callee = expr.vExpression;
        if (!(callee instanceof MemberAccess)) {
            return false;
        }
        
        const base = callee.vExpression;
        if (!(base instanceof Identifier) || base.name !== 'abi') {
            return false;
        }
        
        const memberName = callee.memberName;
        return memberName === 'encode' || 
               memberName === 'encodePacked' || 
               memberName === 'encodeWithSelector' || 
               memberName === 'encodeWithSignature';
    }

    /**
    * Check whether the expression is a function signature string.
    * Example: "transfer(address,uint256)"
     */
    private isFunctionSignatureString(expr: Expression): boolean {
        if (!(expr instanceof Literal)) {
            return false;
        }
        
        if (expr.kind !== LiteralKind.String) {
            return false;
        }
        
        const value = expr.value;
          // Function signature pattern: "functionName(type1,type2,...)"
        const signaturePattern = /^[a-zA-Z_][a-zA-Z0-9_]*\([^)]*\)$/;
        return signaturePattern.test(value);
    }

    /**
      * Check whether the expression is a 4-byte selector.
      * Example: bytes4(keccak256("...")) or bytes4(sha3("..."))
     */
    private isBytes4Selector(expr: Expression): boolean {
        if (!(expr instanceof FunctionCall)) {
            return false;
        }
        
        const callee = expr.vExpression;
        
        // Check for the bytes4(...) form.
        if (callee instanceof Identifier && callee.name === 'bytes4') {
            return true;
        }
        
        // It may also appear as an ElementaryTypeNameExpression for bytes4.
        if ((callee as any).typeString === 'type(bytes4)') {
            return true;
        }
        
        return false;
    }

    /**
    * Check whether the expression has bytes type.
     */
    private isBytesType(expr: Expression): boolean {
        const typeString = expr.typeString;
        return typeString === 'bytes' || 
               typeString === 'bytes memory' || 
               typeString === 'bytes calldata' ||
               typeString === 'bytes storage';
    }

    /**
    * Transform the call.
     */
    private transformCall(call: FunctionCall, pattern: ArgumentPattern): void {
        if (!this.context) return;
        
        const args = call.vArguments;
        
        let encodeFunctionName: string;
        let encodeArgs: Expression[];
        
        switch (pattern) {
            case ArgumentPattern.SIGNATURE_STRING:
                // abi.encodeWithSignature("sig", arg2, ...)
                encodeFunctionName = 'encodeWithSignature';
                encodeArgs = [...args];
                break;
                
            case ArgumentPattern.SELECTOR:
                // abi.encodeWithSelector(selector, arg2, ...)
                encodeFunctionName = 'encodeWithSelector';
                encodeArgs = [...args];
                break;
                
            case ArgumentPattern.SINGLE_ENCODE:
            case ArgumentPattern.MULTI_ENCODE:
                // abi.encode(arg1, arg2, ...)
                encodeFunctionName = 'encode';
                encodeArgs = [...args];
                break;
                
            default:
                return;
        }
        
        // Create the abi.encode* FunctionCall.
        const abiEncodeCall = this.createAbiEncodeCall(encodeFunctionName, encodeArgs, call.src);
        
        if (abiEncodeCall) {
            // Replace the original call arguments with the new abi.encode* call.
            this.replaceCallArguments(call, [abiEncodeCall]);
        }
    }

    /**
    * Create an abi.encode* FunctionCall.
     */
    private createAbiEncodeCall(
        functionName: string,
        args: Expression[],
        src: string
    ): FunctionCall | null {
        if (!this.context) return null;
        
        try {
            // Create the abi Identifier.
            const abiIdentifier = new Identifier(
                this.getNextId(),
                src,
                'abi',
                undefined,
                'abi',
                -1  // referencedDeclaration
            );
            abiIdentifier.context = this.context;
            
            // Create the MemberAccess node for abi.encode*.
            const memberAccess = new MemberAccess(
                this.getNextId(),
                src,
                `function (${this.getEncodeTypeString(functionName)})`,
                undefined,
                abiIdentifier,
                functionName,
                -1  // referencedDeclaration
            );
            memberAccess.context = this.context;
            (abiIdentifier as any).parent = memberAccess;
            
            // Create the FunctionCall.
            const functionCall = new FunctionCall(
                this.getNextId(),
                src,
                'bytes memory',
                undefined,
                FunctionCallKind.FunctionCall,
                memberAccess,
                args
            );
            functionCall.context = this.context;
            (memberAccess as any).parent = functionCall;
            
            // Set parent references for the arguments.
            for (const arg of args) {
                (arg as any).parent = functionCall;
            }
            
            return functionCall;
        } catch (e) {
            console.warn(`[CallPadding] Failed to create abi.${functionName} call: ${e}`);
            return null;
        }
    }

    /**
    * Get the type string for the encoding function.
     */
    private getEncodeTypeString(functionName: string): string {
        switch (functionName) {
            case 'encode':
                return '...';
            case 'encodePacked':
                return '...';
            case 'encodeWithSelector':
                return 'bytes4, ...';
            case 'encodeWithSignature':
                return 'string, ...';
            default:
                return '...';
        }
    }

    /**
     * Replace the call arguments.
     */
    private replaceCallArguments(call: FunctionCall, newArgs: Expression[]): void {
        // vArguments is readonly, so update the internal property directly.
        (call as any).vArguments = newArgs;
        
        // Set parent references.
        for (const arg of newArgs) {
            (arg as any).parent = call;
        }
    }
}
