/**
 * global-log-functions.ts
 * 
 * Solidity 0.8 Removed Feature: global log0-log4 functions
 * 
 * Breaking Change (0.8.0):
 * - the global functions log0, log1, log2, log3, and log4 were removed
 * - their behavior is still available from inline assembly
 * 
 * Conversion algorithm:
 * - log0(data) → assembly { mstore(0, data) log0(0, 32) }
 * - log1(data, t1) → assembly { mstore(0, data) log1(0, 32, t1) }
 * - log2(data, t1, t2) → assembly { mstore(0, data) log2(0, 32, t1, t2) }
 * - log3(data, t1, t2, t3) → assembly { mstore(0, data) log3(0, 32, t1, t2, t3) }
 * - log4(data, t1, t2, t3, t4) → assembly { mstore(0, data) log4(0, 32, t1, t2, t3, t4) }
 * 
 * Steps:
 * 1. Take the first argument (data) into the assembly block
 * 2. Write it to the start of memory with mstore(0, data)
 * 3. Evaluate the remaining arguments (topics)
 * 4. Execute the corresponding logN opcode with memory offset 0 and fixed length 32
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    Identifier,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Information about a log0-log4 function call.
 */
interface LogCallInfo {
    funcCall: FunctionCall;
    logLevel: number;  // 0-4
    dataArg: string;   // Source code of the first argument (data)
    topicArgs: string[];  // Source code of the remaining arguments (topics)
    offset: number;
    length: number;
}

/**
 * Upgrader that converts global log0-log4 functions to inline assembly.
 */
export class GlobalLogFunctionsUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'globalLogFunctions';
    readonly description = 'Convert global log0-log4 functions to inline assembly in 0.8';

    private readonly LOG_FUNCTIONS = ['log0', 'log1', 'log2', 'log3', 'log4'];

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
     * Check whether this is a log0-log4 function call.
     */
    private isGlobalLogCall(funcCall: FunctionCall): { isLog: boolean; level: number } {
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);

        if (exprType === 'Identifier') {
            const identifier = expr as Identifier;
            const name = identifier.name;
            
            const index = this.LOG_FUNCTIONS.indexOf(name);
            if (index !== -1) {
                return { isLog: true, level: index };
            }
        }

        return { isLog: false, level: -1 };
    }

    /**
     * Collect log function calls.
     */
    private collectLogCalls(sourceUnit: SourceUnit, sourceCode: string): LogCallInfo[] {
        const logCalls: LogCallInfo[] = [];

        for (const funcCall of sourceUnit.getChildrenByType(FunctionCall, true)) {
            const { isLog, level } = this.isGlobalLogCall(funcCall);
            if (!isLog) continue;

            if (!funcCall.src) continue;

            const args = Array.from(funcCall.vArguments);
            
            // log0 takes 1 argument, log1 takes 2, ..., and log4 takes 5.
            const expectedArgs = level + 1;
            if (args.length !== expectedArgs) continue;

            const [offset, length] = funcCall.src.split(':').map(Number);

            // Get the first argument (data).
            const dataArg = args[0];
            if (!dataArg.src) continue;
            const [dataOffset, dataLength] = dataArg.src.split(':').map(Number);
            const dataCode = sourceCode.slice(dataOffset, dataOffset + dataLength);

            // Get the remaining arguments (topics).
            const topicArgs: string[] = [];
            for (let i = 1; i < args.length; i++) {
                const topicArg = args[i];
                if (!topicArg.src) continue;
                const [topicOffset, topicLength] = topicArg.src.split(':').map(Number);
                const topicCode = sourceCode.slice(topicOffset, topicOffset + topicLength);
                topicArgs.push(topicCode);
            }

            logCalls.push({
                funcCall,
                logLevel: level,
                dataArg: dataCode,
                topicArgs,
                offset,
                length
            });
        }

        return logCalls;
    }

    /**
     * Generate the assembly block code.
     */
    private generateAssemblyCode(info: LogCallInfo): string {
        const { logLevel, dataArg, topicArgs } = info;

        // Build the topics portion.
        const topicsStr = topicArgs.length > 0 ? ', ' + topicArgs.join(', ') : '';

        // Generate the assembly block.
        // log0(data) → assembly { mstore(0, data) log0(0, 32) }
        // log1(data, t1) → assembly { mstore(0, data) log1(0, 32, t1) }
        const assemblyCode = `assembly { mstore(0, ${dataArg}) log${logLevel}(0, 32${topicsStr}) }`;

        return assemblyCode;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformLogCallsInSource(
        sourceUnit: SourceUnit,
        logCalls: LogCallInfo[]
    ): void {
        if (logCalls.length === 0) return;

        const originalSourceCode = sourceUnit.sourceEntryKey;

        // Sort in descending order so replacements from the end do not shift later offsets.
        const sorted = [...logCalls].sort((a, b) => b.offset - a.offset);

        // Collect replacement information for each transformation.
        interface Replacement {
            offset: number;
            length: number;
            newCode: string;
        }
        const replacements: Replacement[] = [];

        for (const info of sorted) {
            const newCode = this.generateAssemblyCode(info);
            replacements.push({
                offset: info.offset,
                length: info.length,
                newCode
            });
        }

        // Apply replacements in descending order.
        let sourceCode = originalSourceCode;
        for (const { offset, length, newCode } of replacements) {
            sourceCode =
                sourceCode.slice(0, offset) +
                newCode +
                sourceCode.slice(offset + length);
        }

        sourceUnit.sourceEntryKey = sourceCode;
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        const sourceCode = node.sourceEntryKey;

        // Collect log function calls.
        const logCalls = this.collectLogCalls(node, sourceCode);

        if (logCalls.length === 0) {
            console.log('[GlobalLogFunctions] No global log0-log4 calls found');
            return;
        }

        console.log(`[GlobalLogFunctions] Found ${logCalls.length} global log call(s)`);

        // Apply the source-code transformation.
        this.transformLogCallsInSource(node, logCalls);

        console.log(`[APPLIED] GlobalLogFunctionsUpgrader: Converted log0-log4 to inline assembly (${logCalls.length})`);
    }
}
