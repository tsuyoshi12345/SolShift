/**
 * AbiEncoderPaddingUpgrader
 *
 * NOTE: This upgrader is not currently used.
 * NOTE: It was merged into single-bytes-argument.ts.
 *
 * In Solidity 0.5, the ABI encoder properly pads byte arrays and strings
 * coming from calldata when used in external function calls or abi.encode.
 *
 * Original breaking change:
 *   The ABI encoder now properly pads byte arrays and strings from calldata
 *   (msg.data and external function parameters) when used in external function
 *   calls and in abi.encode. For unpadded encoding, use abi.encodePacked.
 *   The ABI decoder reverts in the beginning of functions and in abi.decode()
 *   if passed calldata is too short or points out of bounds.
 *   Dirty higher order bits are still simply ignored.
 *
 * This upgrader wraps arguments with the appropriate abi.encode* function
 * depending on the context:
 *
 * Case 1: Arguments to hash functions (keccak256, sha256, ripemd160)
 *   -> Wrap with abi.encodePacked(...) to preserve the v0.4 packed encoding
 *
 * Case 2: Message construction for ecrecover
 *   -> Use abi.encodePacked(...) to preserve signature verification behavior
 *
 * Case 3: Everything else (.call arguments, event arguments, etc.)
 *   -> Use abi.encode(...) for standard padded encoding
 *
 * Example conversions:
 *   keccak256(a, b, c) -> keccak256(abi.encodePacked(a, b, c))
 *   sha256(a, b)       -> sha256(abi.encodePacked(a, b))
 *
 * This functionality was merged into single-bytes-argument.ts
 * (SingleBytesArgumentUpgrader), which also handles argument rewriting for
 * .call() / .delegatecall() / .staticcall() in a more comprehensive way.
 */

/*
 * === The code below is disabled and kept only for reference ===
 */

/*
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
    Expression,
    FunctionCallKind
} from 'solc-typed-ast';

import { BaseASTUpgrader } from '../../base';

/**
 * Hash function names.
 */
const HASH_FUNCTIONS = new Set([
    'keccak256',
    'sha256',
    'ripemd160',
    'sha3'  // sha3 is also used in 0.4.x
]);

/**
 * Functions related to signature verification.
 */
const SIGNATURE_FUNCTIONS = new Set([
    'ecrecover'
]);

/**
 * Function names used to check whether a value is already wrapped with abi.encode*.
 */
/*
const ABI_ENCODE_FUNCTIONS = new Set([
    'encode',
    'encodePacked',
    'encodeWithSelector',
    'encodeWithSignature'
]);

export class AbiEncoderPaddingUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'AbiEncoderPaddingUpgrader';
    readonly description = 'Handle ABI encoder padding changes for hash functions and similar cases';

    private context: ASTContext | null = null;
    private nextIdCounter: number = 0;
    private processedCalls: Set<number> = new Set();

     // Support SourceUnit only.
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    // Run the transformation.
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

    //
    // Get the next ID.
    private getNextId(): number {
        return this.nextIdCounter++;
    }


    // Process all functions inside a contract.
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


    // Process a function body.
    private processFunction(func: FunctionDefinition): void {
        if (func.vBody) {
            this.processStatements(func.vBody.vStatements);
        }
    }

    // Process a list of statements.
    private processStatements(statements: readonly ASTNode[]): void {
        for (const stmt of statements) {
            this.processNode(stmt);
        }
    }

    //
    // Process nodes recursively.
    //
    private processNode(node: ASTNode): void {
        // Check FunctionCall nodes.
        if (node instanceof FunctionCall) {
            this.checkAndTransformCall(node);
        }

        // Process child nodes recursively.
        for (const child of node.children) {
            this.processNode(child);
        }
    }

    //
    // Check a function call and transform it if needed.
    private checkAndTransformCall(call: FunctionCall): void {
        // Skip calls that were already processed.
        if (this.processedCalls.has(call.id)) return;

        // Get the callee function name.
        const functionName = this.getFunctionName(call);
        if (!functionName) return;

        // Case 1 & 2: hash functions or signature verification helpers.
        if (HASH_FUNCTIONS.has(functionName) || SIGNATURE_FUNCTIONS.has(functionName)) {
            this.transformHashOrSignatureCall(call, functionName);
            return;
        }

        // Case 3: other calls are handled by a different upgrader (CallPaddingUpgrader).
    }

    // Transform hash function or signature verification calls.
    private transformHashOrSignatureCall(call: FunctionCall, functionName: string): void {
        const args = call.vArguments;

        // No arguments means nothing to transform.
        if (args.length === 0) return;

        // Skip if the arguments are already wrapped with abi.encode*.
        if (this.isAlreadyEncoded(args)) return;

        // A single bytes/string argument needs no change.
        // In v0.5, a single bytes/string value remains fine.
        if (args.length === 1 && this.isBytesOrString(args[0])) {
            return;
        }

        // For multiple arguments, or a single non-bytes/string argument,
        // wrap with abi.encodePacked.
        this.wrapWithAbiEncodePacked(call, args);
        this.processedCalls.add(call.id);
    }

    //
    // Get the function name of a call.
    //
    private getFunctionName(call: FunctionCall): string | null {
        const expr = call.vExpression;

        // Direct Identifier (keccak256, sha256, etc.).
        if (expr instanceof Identifier) {
            return expr.name;
        }

        // MemberAccess (abi.encode, etc.).
        if (expr instanceof MemberAccess) {
            return expr.memberName;
        }

        return null;
    }

    //
    // Check whether the value is already wrapped with abi.encode*.
    //
    private isAlreadyEncoded(args: readonly Expression[]): boolean {
        if (args.length !== 1) return false;

        const arg = args[0];
        if (!(arg instanceof FunctionCall)) return false;

        const expr = arg.vExpression;
        if (!(expr instanceof MemberAccess)) return false;

        // Check whether this is abi.encode*.
        if (ABI_ENCODE_FUNCTIONS.has(expr.memberName)) {
            const base = expr.vExpression;
            if (base instanceof Identifier && base.name === 'abi') {
                return true;
            }
        }

        return false;
    }

    //
    // Check whether the expression has bytes or string type.
    //
    private isBytesOrString(expr: Expression): boolean {
        const typeString = expr.typeString || '';
        return typeString === 'bytes' || 
               typeString === 'string' || 
               typeString.startsWith('bytes ') ||  // bytes memory/calldata
               typeString.startsWith('string ');   // string memory/calldata
    }

    //
    // Wrap the arguments with abi.encodePacked.
    //
    private wrapWithAbiEncodePacked(call: FunctionCall, args: readonly Expression[]): void {
        if (!this.context) return;

        try {
            // Create the abi.encodePacked(...) FunctionCall.
            const encodedCall = this.createAbiEncodePackedCall(args, call.src);
            if (!encodedCall) return;

            // Replace the original call arguments.
            (call as any).vArguments = [encodedCall];

            // Set the parent reference.
            (encodedCall as any).parent = call;
        } catch (e) {
            console.warn(`[AbiEncoderPadding] Failed to wrap arguments: ${e}`);
        }
    }

    //
    // Create the abi.encodePacked(...) FunctionCall.
    //
    private createAbiEncodePackedCall(args: readonly Expression[], src: string): FunctionCall | null {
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

            // Create the MemberAccess node for abi.encodePacked.
            const memberAccess = new MemberAccess(
                this.getNextId(),
                src,
                'function (...) pure returns (bytes memory)',
                undefined,
                abiIdentifier,
                'encodePacked',
                -1  // referencedDeclaration
            );
            memberAccess.context = this.context;
            (abiIdentifier as any).parent = memberAccess;

            // Create the FunctionCall.
            const argsArray = [...args];  // Copy the array.
            const functionCall = new FunctionCall(
                this.getNextId(),
                src,
                'bytes memory',
                undefined,
                FunctionCallKind.FunctionCall,
                memberAccess,
                argsArray
            );
            functionCall.context = this.context;
            (memberAccess as any).parent = functionCall;

            // Set parent references for the arguments.
            for (const arg of argsArray) {
                (arg as any).parent = functionCall;
            }

            return functionCall;
        } catch (e) {
            console.warn(`[AbiEncoderPadding] Failed to create abi.encodePacked call: ${e}`);
            return null;
        }
    }
}
*/
