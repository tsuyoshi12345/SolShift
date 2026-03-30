/**
 * NatSpec @return parameter name upgrader
 * 
 * Since Solidity 0.6.0, NatSpec @return tags must include the return
 * parameter name.
 * 
 * Before:
 *   /// @return The balance
 *   function balanceOf(address _owner) public view returns (uint256 balance);
 * 
 * After:
 *   /// @return balance The balance
 *   function balanceOf(address _owner) public view returns (uint256 balance);
 * 
 * Processing rules:
 * 1. Detect @return tags in FunctionDefinition.documentation
 * 2. Read return parameter names from returnParameters
 * 3. Convert @return <description> to @return <parameterName> <description>
 * 4. If multiple @return tags exist, assign parameter names in order
 * 5. Skip conversion when return values are unnamed
 *    (for example, returns (uint256))
 */
import {
    FunctionDefinition,
    ASTNode,
    ASTContext,
    StructuredDocumentation
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * NatSpec @return parameter name upgrader.
 */
export class NatSpecReturnParamUpgrader extends BaseASTUpgrader<FunctionDefinition> {
    readonly name = 'natspecReturnParam';
    readonly description = 'Add return parameter names to NatSpec @return tags (required in Solidity 0.6+)';

    isSupportedNode(node: ASTNode): node is FunctionDefinition {
        return node instanceof FunctionDefinition;
    }

    process(node: FunctionDefinition, context: ASTContext): void {
        // Skip functions without documentation.
        if (!node.documentation) {
            return;
        }

        // Extract the documentation text.
        let docText: string;
        if (typeof node.documentation === 'string') {
            docText = node.documentation;
        } else if (node.documentation instanceof StructuredDocumentation) {
            docText = node.documentation.text;
        } else if ((node.documentation as any)?.text) {
            docText = (node.documentation as any).text;
        } else {
            return;
        }

        // Skip when there is no @return tag.
        if (!docText.includes('@return')) {
            return;
        }

        // Get the return parameters.
        const returnParams = node.vReturnParameters?.vParameters;
        const returnCount = returnParams ? returnParams.length : 0;

        // If there are no return values, remove @return tags.
        if (returnCount === 0) {
            // Remove lines containing @return.
            // Pattern: leading whitespace + * + whitespace + @return + content + newline
            const newDocText = docText
                .replace(/\n?\s*\*?\s*@return\s+[^\n@]*/g, '')
                .replace(/\n?\s*@return\s+[^\n@]*/g, '');
            
            if (newDocText !== docText) {
                if (typeof node.documentation === 'string') {
                    (node as any).documentation = newDocText;
                } else if (node.documentation instanceof StructuredDocumentation) {
                    (node.documentation as any).text = newDocText;
                } else if ((node.documentation as any)?.text) {
                    (node.documentation as any).text = newDocText;
                }
                
                const funcName = node.name || '(fallback)';
                console.log(`[APPLIED] ${this.name}: removed unnecessary @return tag from ${funcName} (no return values)`);
            }
            return;
        }

        // Rewrite @return tags.
        let modified = false;
        let paramIndex = 0;
        
        // Count @return tags.
        const returnTagMatches = docText.match(/@return\s+/g);
        const returnTagCount = returnTagMatches ? returnTagMatches.length : 0;
        
        // Remove excess @return tags when there are more tags than return values.
        if (returnTagCount > returnCount) {
            // Keep only the first returnCount tags and remove the rest.
            let tagIndex = 0;
            const newDocText = docText.replace(
                /@return\s+[^\n@]*/g,
                (match) => {
                    tagIndex++;
                    if (tagIndex > returnCount) {
                        modified = true;
                        return '';
                    }
                    return match;
                }
            );
            
            if (modified) {
                // Normalize blank lines.
                const cleanedDocText = newDocText
                    .replace(/\n\s*\*\s*\n\s*\*\s*\n/g, '\n * \n')
                    .replace(/\n\s*\*\s*$/g, '');
                
                if (typeof node.documentation === 'string') {
                    (node as any).documentation = cleanedDocText;
                } else if (node.documentation instanceof StructuredDocumentation) {
                    (node.documentation as any).text = cleanedDocText;
                } else if ((node.documentation as any)?.text) {
                    (node.documentation as any).text = cleanedDocText;
                }
                
                const funcName = node.name || '(fallback)';
                console.log(`[APPLIED] ${this.name}: removed excess @return tags from ${funcName} (${returnTagCount} → ${returnCount})`);
            }
            // Continue only if parameter names may still need to be added.
            docText = typeof node.documentation === 'string' 
                ? (node as any).documentation 
                : (node.documentation as any)?.text || docText;
            modified = false;
        }
        
        // Collect named return parameters.
        const namedReturnParams = returnParams!
            .map(p => p.name)
            .filter(name => name && name.length > 0);

        // If no return values are named, the work is already done.
        if (namedReturnParams.length === 0) {
            return;
        }

        // Rewrite @return tags of the form "@return <description>".
        // Skip tags that already start with a parameter name.
        const newDocText = docText.replace(
            /@return\s+(.+?)(?=\n|@|\*\/|$)/g,
            (match, description) => {
                // Skip when the description already starts with a parameter name.
                const descTrimmed = description.trim();
                const firstWord = descTrimmed.split(/\s+/)[0];
                
                // Skip if the first word already matches a return parameter name.
                if (namedReturnParams.includes(firstWord)) {
                    paramIndex++;
                    return match;
                }

                // Prepend the parameter name.
                if (paramIndex < namedReturnParams.length) {
                    const paramName = namedReturnParams[paramIndex];
                    paramIndex++;
                    modified = true;
                    return `@return ${paramName} ${descTrimmed}`;
                }

                return match;
            }
        );

        // Apply changes only when something was modified.
        if (modified) {
            if (typeof node.documentation === 'string') {
                (node as any).documentation = newDocText;
            } else if (node.documentation instanceof StructuredDocumentation) {
                (node.documentation as any).text = newDocText;
            } else if ((node.documentation as any)?.text) {
                (node.documentation as any).text = newDocText;
            }
            
            const funcName = node.name || '(fallback)';
            console.log(`[APPLIED] ${this.name}: added parameter names to @return tags in ${funcName}`);
        }
    }
}
