/**
 * SingleBytesArgumentUpgrader - Handles argument changes for low-level calls and hash functions.
 *
 * In Solidity 0.5, the following functions accept only a single bytes argument:
 * - .call(), .delegatecall(), .staticcall()
 * - keccak256(), sha256(), ripemd160()
 *
 * Because of this change, arguments are no longer padded implicitly.
 * Call sites must now state explicitly how arguments should be concatenated.
 *
 * Conversion patterns:
 *
 * 1. Empty call
 *    .call() -> .call("")
 *
 * 2. Function signature string plus arguments
 *    .call("func(uint)", a, b) -> .call(abi.encodeWithSignature("func(uint)", a, b))
 *
 * 3. 4-byte selector plus arguments
 *    .call(bytes4(keccak256("f(uint)")), a, b) -> .call(abi.encodeWithSelector(bytes4(keccak256("f(uint)")), a, b))
 *    Recommended: -> .call(abi.encodeWithSignature("f(uint)", a, b))
 *
 * 4. Multiple arguments without a signature string
 *    .call(a, b, c) -> .call(abi.encode(a, b, c))
 *
 * 5. Multiple arguments to hash functions
 *    keccak256(a, b, c) -> keccak256(abi.encodePacked(a, b, c))
 *    sha256(a, b) -> sha256(abi.encodePacked(a, b))
 *    ripemd160(a, b) -> ripemd160(abi.encodePacked(a, b))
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
    FunctionCallKind
} from 'solc-typed-ast';

import { BaseASTUpgrader } from '../../base';

/**
 * Low-level call methods.
 */
const LOW_LEVEL_CALL_METHODS = new Set(['call', 'delegatecall', 'staticcall']);

/**
 * Hash functions.
 */
const HASH_FUNCTIONS = new Set(['keccak256', 'sha256', 'ripemd160', 'sha3']);

/**
 * Used to detect expressions already wrapped with abi.encode*.
 */
const ABI_ENCODE_FUNCTIONS = new Set([
    'encode',
    'encodePacked',
    'encodeWithSelector',
    'encodeWithSignature'
]);

/**
 * Argument pattern kinds.
 */
enum ArgumentPattern {
    /** No arguments. */
    EMPTY = 'empty',
    /** Function signature string. */
    SIGNATURE_STRING = 'signature',
    /** 4-byte selector. */
    SELECTOR = 'selector',
    /** Single argument. */
    SINGLE = 'single',
    /** Multiple arguments without a signature string. */
    MULTI = 'multi',
    /** No conversion needed because abi.encode* is already used. */
    ALREADY_ENCODED = 'already',
    /** No conversion needed for a single bytes argument. */
    SINGLE_BYTES = 'single_bytes'
}

export class SingleBytesArgumentUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'SingleBytesArgumentUpgrader';
    readonly description = 'Handle low-level call and hash function argument changes to a single bytes payload';

    private context: ASTContext | null = null;
    private nextIdCounter: number = 0;
    private processedCalls: Set<number> = new Set();

    /**
    * Support SourceUnit only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
    * Main entry point.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.context = context;
        this.nextIdCounter = context.lastId + 1;
        this.processedCalls.clear();

        // Process all contracts.
        for (const contract of sourceUnit.vContracts) {
            this.processContract(contract);
        }

        // Process free functions as well.
        for (const func of sourceUnit.vFunctions) {
            if (func.vBody) {
                this.processFunction(func);
            }
        }
    }

    /**
    * Get the next ID.
     */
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
        // Skip calls that were already processed.
        if (this.processedCalls.has(call.id)) {
            return;
        }

        // Low-level call handling.
        const isLowLevel = this.isLowLevelCall(call);
        if (isLowLevel) {
            this.processLowLevelCall(call);
            return;
        }

        // Hash function handling.
        if (this.isHashFunction(call)) {
            this.processHashFunction(call);
            return;
        }
    }

    // =========================================================================
    // Low-level call handling
    // =========================================================================

    /**
     * Check whether this is a low-level call (.call, .delegatecall, .staticcall).
     * Also supports .value().gas() chains.
     *
     * Example patterns:
     *   addr.call(data) -> vExpression is MemberAccess(call)
     *   addr.call.value(1)(data) -> the outermost FunctionCall has FunctionCall(.value) as vExpression
     *   addr.call.value(1).gas(g)(data) -> the outermost FunctionCall has FunctionCall(.gas) as vExpression
     *
     * Important: inner FunctionCall nodes that carry arguments for .value() or .gas()
     * are not themselves low-level calls.
     * Example: in target.call.value(msg.value), msg.value is an argument to .value().
     * Only the outermost FunctionCall, which carries the actual calldata, is the low-level call.
     */
    private isLowLevelCall(call: FunctionCall): boolean {
        const expr = call.vExpression;

        // vExpression is MemberAccess: addr.call(data)
        if (expr instanceof MemberAccess) {
            return LOW_LEVEL_CALL_METHODS.has(expr.memberName);
        }

        // vExpression is FunctionCall: addr.call.value(v)(data) or addr.call.value(v).gas(g)(data)
        // In these cases, the inner FunctionCall invokes .value() or .gas().
        if (expr instanceof FunctionCall) {
            // Check whether the inner FunctionCall targets MemberAccess(.gas or .value).
            const innerExpr = expr.vExpression;
            if (innerExpr instanceof MemberAccess) {
                if (innerExpr.memberName === 'gas' || innerExpr.memberName === 'value') {
                    // Keep walking the chain to find .call/.delegatecall/.staticcall.
                    return this.hasLowLevelCallInChain(innerExpr.vExpression);
                }
            }
        }

        return false;
    }

    /**
    * Walk a chain and check whether it contains a low-level call.
     */
    private hasLowLevelCallInChain(node: ASTNode): boolean {
        if (node instanceof MemberAccess) {
            if (LOW_LEVEL_CALL_METHODS.has(node.memberName)) {
                return true;
            }
            // Keep walking through .value and .gas.
            if (node.memberName === 'value' || node.memberName === 'gas') {
                return this.hasLowLevelCallInChain(node.vExpression);
            }
        }
        if (node instanceof FunctionCall) {
            return this.hasLowLevelCallInChain(node.vExpression);
        }
        return false;
    }

    /**
    * Process a low-level call.
     */
    private processLowLevelCall(call: FunctionCall): void {
        const args = call.vArguments;
        const pattern = this.detectLowLevelCallPattern(args);

        switch (pattern) {
            case ArgumentPattern.EMPTY:
                // .call() -> .call("")
                this.transformToEmptyString(call);
                break;

            case ArgumentPattern.SIGNATURE_STRING:
                // .call("func(uint)", a, b) -> .call(abi.encodeWithSignature("func(uint)", a, b))
                this.wrapWithAbiEncode(call, 'encodeWithSignature', args);
                break;

            case ArgumentPattern.SELECTOR:
                // .call(bytes4(...), a, b) -> .call(abi.encodeWithSelector(bytes4(...), a, b))
                this.wrapWithAbiEncode(call, 'encodeWithSelector', args);
                break;

            case ArgumentPattern.MULTI:
                // .call(a, b, c) -> .call(abi.encode(a, b, c))
                this.wrapWithAbiEncode(call, 'encode', args);
                break;

            case ArgumentPattern.SINGLE:
                // Single argument, but not bytes.
                // .call(data) -> .call(abi.encode(data))
                this.wrapWithAbiEncode(call, 'encode', args);
                break;

            // ALREADY_ENCODED and SINGLE_BYTES require no rewrite.
        }

        this.processedCalls.add(call.id);
    }

    /**
     * Determine the argument pattern for a low-level call.
     */
    private detectLowLevelCallPattern(args: readonly Expression[]): ArgumentPattern {
        // No arguments.
        if (args.length === 0) {
            return ArgumentPattern.EMPTY;
        }

        const firstArg = args[0];

        // Already uses abi.encode*.
        if (this.isAbiEncodeCall(firstArg)) {
            return ArgumentPattern.ALREADY_ENCODED;
        }

        // Single argument with bytes type.
        if (args.length === 1) {
            if (this.isBytesType(firstArg)) {
                return ArgumentPattern.SINGLE_BYTES;
            }
            // Check string literals.
            if (firstArg instanceof Literal && firstArg.kind === LiteralKind.String) {
                // Empty strings need no rewrite.
                if (firstArg.value === '') {
                    return ArgumentPattern.SINGLE_BYTES;
                }
                // Function signature pattern.
                if (this.isFunctionSignature(firstArg.value)) {
                    // A lone signature string means there are no payload arguments,
                    // so use encodeWithSignature.
                    return ArgumentPattern.SIGNATURE_STRING;
                }
            }
            return ArgumentPattern.SINGLE;
        }

        // Multiple arguments.
        // Starts with a function signature string.
        if (firstArg instanceof Literal && 
            firstArg.kind === LiteralKind.String &&
            this.isFunctionSignature(firstArg.value)) {
            return ArgumentPattern.SIGNATURE_STRING;
        }

        // Starts with a 4-byte selector.
        if (this.isBytes4Selector(firstArg)) {
            return ArgumentPattern.SELECTOR;
        }

        // All other multi-argument cases.
        return ArgumentPattern.MULTI;
    }

    // =========================================================================
    // Hash function handling
    // =========================================================================

    /**
    * Check whether the call targets a hash function.
     */
    private isHashFunction(call: FunctionCall): boolean {
        const expr = call.vExpression;

        if (expr instanceof Identifier) {
            return HASH_FUNCTIONS.has(expr.name);
        }

        return false;
    }

    /**
    * Process a hash function call.
     */
    private processHashFunction(call: FunctionCall): void {
        const args = call.vArguments;

        // No rewrite is needed for no arguments, single bytes/string-compatible arguments,
        // or already encoded inputs.
        if (args.length === 0) {
            return;
        }

        if (args.length === 1) {
            // A single bytes argument needs no rewrite.
            if (this.isBytesType(args[0])) {
                return;
            }
            // String literals also need no rewrite.
            // They can be implicitly converted to bytes, and wrapping them would
            // stop them from being constant expressions, which would break constant
            // initializers such as keccak256("...").
            if (args[0] instanceof Literal && args[0].kind === LiteralKind.String) {
                return;
            }
            // Already wrapped with abi.encode*.
            if (this.isAbiEncodeCall(args[0])) {
                return;
            }
        }

        // For multiple arguments, or a single non-bytes/string argument,
        // wrap with abi.encodePacked.
        this.wrapWithAbiEncode(call, 'encodePacked', args);
        this.processedCalls.add(call.id);
    }

    // =========================================================================
    // Transformation helpers
    // =========================================================================

    /**
    * Convert to an empty string argument.
     */
    private transformToEmptyString(call: FunctionCall): void {
        if (!this.context) return;

        try {
            // Create the empty string literal.
            const emptyString = new Literal(
                this.getNextId(),
                call.src,
                'literal_string ""',
                undefined,
                LiteralKind.String,
                '',  // hexValue
                ''   // value (empty string)
            );
            emptyString.context = this.context;

            // Replace the arguments.
            (call as any).vArguments = [emptyString];
            (emptyString as any).parent = call;
        } catch (e) {
            console.warn(`[SingleBytesArgument] Failed to transform empty call: ${e}`);
        }
    }

    /**
    * Wrap with abi.encode*.
     */
    private wrapWithAbiEncode(
        call: FunctionCall,
        encodeFunctionName: string,
        args: readonly Expression[]
    ): void {
        if (!this.context) return;

        try {
            const abiEncodeCall = this.createAbiEncodeCall(encodeFunctionName, [...args], call.src);
            if (abiEncodeCall) {
                (call as any).vArguments = [abiEncodeCall];
                (abiEncodeCall as any).parent = call;
            }
        } catch (e) {
            console.warn(`[SingleBytesArgument] Failed to wrap with abi.${encodeFunctionName}: ${e}`);
        }
    }

    /**
    * Create the FunctionCall for abi.encode*.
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
                -1
            );
            abiIdentifier.context = this.context;

            // Create the MemberAccess for abi.encode*.
            const memberAccess = new MemberAccess(
                this.getNextId(),
                src,
                this.getEncodeFunctionTypeString(functionName),
                undefined,
                abiIdentifier,
                functionName,
                -1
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
            console.warn(`[SingleBytesArgument] Failed to create abi.${functionName} call: ${e}`);
            return null;
        }
    }

    /**
    * Get the type string for the encode function.
     */
    private getEncodeFunctionTypeString(functionName: string): string {
        switch (functionName) {
            case 'encode':
                return 'function (...) pure returns (bytes memory)';
            case 'encodePacked':
                return 'function (...) pure returns (bytes memory)';
            case 'encodeWithSelector':
                return 'function (bytes4, ...) pure returns (bytes memory)';
            case 'encodeWithSignature':
                return 'function (string memory, ...) pure returns (bytes memory)';
            default:
                return 'function (...) pure returns (bytes memory)';
        }
    }

    // =========================================================================
    // Type-checking helpers
    // =========================================================================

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

        if (!ABI_ENCODE_FUNCTIONS.has(callee.memberName)) {
            return false;
        }

        const base = callee.vExpression;
        return base instanceof Identifier && base.name === 'abi';
    }

    /**
    * Check whether the string is a function signature.
    * Example: "transfer(address,uint256)"
     */
    private isFunctionSignature(value: string): boolean {
        const signaturePattern = /^[a-zA-Z_][a-zA-Z0-9_]*\([^)]*\)$/;
        return signaturePattern.test(value);
    }

    /**
    * Check whether the expression is a 4-byte selector.
    * Example: bytes4(keccak256("..."))
     */
    private isBytes4Selector(expr: Expression): boolean {
        if (!(expr instanceof FunctionCall)) {
            return false;
        }

        const callee = expr.vExpression;

        // bytes4(...) form
        if (callee instanceof Identifier && callee.name === 'bytes4') {
            return true;
        }

        // bytes4 as an ElementaryTypeNameExpression
        if ((callee as any).typeString === 'type(bytes4)') {
            return true;
        }

        return false;
    }

    /**
    * Check whether the expression has bytes type.
     */
    private isBytesType(expr: Expression): boolean {
        const typeString = expr.typeString || '';
        return typeString === 'bytes' ||
               typeString === 'bytes memory' ||
               typeString === 'bytes calldata' ||
               typeString === 'bytes storage' ||
               typeString.startsWith('bytes') && typeString.includes('memory');
    }

    /**
    * Check whether the expression has bytes or string type.
     */
    private isBytesOrStringType(expr: Expression): boolean {
        const typeString = expr.typeString || '';
        return typeString === 'bytes' ||
               typeString === 'string' ||
               typeString.startsWith('bytes ') ||
               typeString.startsWith('string ') ||
               typeString.includes('bytes memory') ||
               typeString.includes('string memory');
    }
}
