#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import * as fs from "fs";
import * as path from "path";
import { spawn } from "child_process";
import { promisify } from "util";

// Core types for Claude Code conversation data
interface BaseMessage {
  parentUuid: string | null;
  uuid: string;
  sessionId: string;
  timestamp: string;
  cwd: string;
  version: string;
  gitBranch: string;
  type: "user" | "assistant" | "system" | "summary";
  userType?: "external";
  isSidechain: boolean;
  isMeta?: boolean;
}

interface QueryResult<T> {
  data: T[];
  metadata: {
    total: number;
    filtered: number;
    executionTime: number;
    projectsQueried?: string[];
  };
  warnings?: string[];
}

class MemJQServer {
  private server: Server;
  private projectsPath: string;

  constructor() {
    this.server = new Server(
      {
        name: "mem-jq",
        version: "1.0.0",
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.projectsPath = path.join(process.env.HOME || process.env.USERPROFILE || "~", ".claude", "projects");
    this.setupToolHandlers();
  }

  private setupToolHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: [
          {
            name: "query_memory_with_jq_select",
            description: `Query Claude Code conversation memory using jq expressions.
            
Available data structure:
- type: "user" | "assistant" | "system" | "summary"
- timestamp: ISO 8601 format (e.g., "2025-08-12T15:44:07.152Z")
- sessionId: UUID for conversation session
- cwd: working directory (filtered to ~/path)
- version: Claude Code version
- gitBranch: git branch name
- parentUuid: conversation threading
- message: {role, content} - user/assistant messages
- toolUseResult: tool execution results

WORKING query patterns:
- Message content: .[] | select(.timestamp > "2025-08-12" and .message) | {timestamp, type, content: .message.content}
- String content only: .[] | select(.message.content | type == "string") | {timestamp, content: .message.content}
- Text search: .[] | select(.message) | select(.message.content | tostring | test("keyword")) 
- Basic filtering: .[] | select(.type == "assistant") | .type
- Aggregation: group_by(.type) | map({type: .[0].type, count: length})
- Time range: .[] | select(.timestamp > "2025-08-10") | {timestamp, type, cwd}

AVOID these patterns:
- .[] | select(.message.content[0].text) - array indexing often fails
- Complex nested array access without type checking
- Queries on large datasets without time filtering (causes timeouts)

Use safeMode=false to access full message content. Large result sets may cause connection timeouts.`,
            inputSchema: {
              type: "object",
              properties: {
                query: {
                  type: "string",
                  description: "jq expression to execute against conversation data"
                },
                project: {
                  type: "string",
                  description: "Optional project filter (e.g., 'cafedelia', 'kit-chat-prod')"
                },
                limit: {
                  type: "number",
                  description: "Maximum number of results to return (default: 100, max: 1000)",
                  default: 100
                },
                safeMode: {
                  type: "boolean",
                  description: "Enable content filtering to protect sensitive data (default: true)",
                  default: true
                }
              },
              required: ["query"]
            }
          }
        ]
      };
    });

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      if (request.params.name !== "query_memory_with_jq_select") {
        throw new Error(`Unknown tool: ${request.params.name}`);
      }

      const { query, project, limit = 100, safeMode = true } = request.params.arguments as {
        query: string;
        project?: string;
        limit?: number;
        safeMode?: boolean;
      };

      try {
        const result = await this.executeJQQuery(query, project, Math.min(limit, 1000), safeMode);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (error) {
        throw new Error(`Query execution failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  private async executeJQQuery(
    query: string, 
    projectFilter?: string, 
    limit: number = 100, 
    safeMode: boolean = true
  ): Promise<QueryResult<any>> {
    const startTime = Date.now();
    
    // Validate jq query for basic safety
    if (safeMode) {
      this.validateQuery(query);
    }

    // Get all project directories
    const projectDirs = await this.getProjectDirectories();
    const filteredDirs = projectFilter 
      ? projectDirs.filter(dir => dir.includes(projectFilter))
      : projectDirs;

    if (filteredDirs.length === 0) {
      throw new Error(`No projects found${projectFilter ? ` matching "${projectFilter}"` : ""}`);
    }

    // Collect all JSONL data
    const allData: any[] = [];
    const warnings: string[] = [];

    for (const projectDir of filteredDirs) {
      const projectPath = path.join(this.projectsPath, projectDir);
      const files = await fs.promises.readdir(projectPath);
      
      for (const file of files) {
        if (file.endsWith('.jsonl')) {
          try {
            const filePath = path.join(projectPath, file);
            const content = await fs.promises.readFile(filePath, 'utf-8');
            const lines = content.trim().split('\n').filter(line => line.trim());
            
            for (const line of lines) {
              try {
                const parsed = JSON.parse(line);
                
                // Only include objects with the expected structure
                if (typeof parsed === 'object' && parsed !== null) {
                  // Apply content filtering in safe mode
                  if (safeMode) {
                    const filtered = this.filterSensitiveContent(parsed);
                    allData.push(filtered);
                  } else {
                    allData.push(parsed);
                  }
                }
              } catch (parseError) {
                warnings.push(`Failed to parse line in ${projectDir}/${file}`);
              }
            }
          } catch (fileError) {
            warnings.push(`Failed to read file: ${projectDir}/${file}`);
          }
        }
      }
    }

    // Check if we have any data to query
    if (allData.length === 0) {
      return {
        data: [],
        metadata: {
          total: 0,
          filtered: 0,
          executionTime: Date.now() - startTime,
          ...(projectFilter && { projectsQueried: filteredDirs })
        },
        warnings: warnings.length > 0 ? warnings : undefined
      };
    }

    // Execute jq query
    const queryResult = await this.runJQQuery(query, allData);
    
    // Apply limit
    const limitedResult = queryResult.slice(0, limit);
    
    const executionTime = Date.now() - startTime;

    return {
      data: limitedResult,
      metadata: {
        total: allData.length,
        filtered: queryResult.length,
        executionTime,
        ...(projectFilter && { projectsQueried: filteredDirs }),
        ...(filteredDirs.length <= 5 && { projectsQueried: filteredDirs })
      },
      warnings: warnings.length > 0 ? warnings : undefined
    };
  }

  private validateQuery(query: string): void {
    // Basic validation to prevent obviously dangerous operations
    const dangerousPatterns = [
      /\$\(.*\)/,  // Command substitution
      /`.*`/,      // Backticks
      /system/,    // System calls
      /exec/,      // Exec functions
      /eval/,      // Eval functions
    ];

    for (const pattern of dangerousPatterns) {
      if (pattern.test(query)) {
        throw new Error(`Query contains potentially unsafe pattern: ${pattern.source}`);
      }
    }

    // Ensure it's a valid jq expression by basic syntax check
    if (query.includes('..') && !query.includes('.|.')) {
      // Allow recursive descent but be cautious
    }
  }

  private filterSensitiveContent(data: any): any {
    if (!data || typeof data !== 'object') {
      return data;
    }

    const filtered = { ...data };

    // Remove or sanitize sensitive fields
    if (filtered.cwd) {
      // Replace full paths with relative paths
      filtered.cwd = filtered.cwd.replace(/^\/home\/[^\/]+/, '~');
    }

    // Filter tool use results that might contain file contents
    if (filtered.toolUseResult?.content && typeof filtered.toolUseResult.content === 'string') {
      if (filtered.toolUseResult.content.length > 500) {
        filtered.toolUseResult.content = '[CONTENT_FILTERED: ' + filtered.toolUseResult.content.length + ' chars]';
      }
    }

    // Filter file paths in tool results
    if (filtered.toolUseResult?.filePath) {
      filtered.toolUseResult.filePath = filtered.toolUseResult.filePath.replace(/^\/home\/[^\/]+/, '~');
    }

    // Recursively filter nested objects
    for (const key in filtered) {
      if (typeof filtered[key] === 'object' && filtered[key] !== null) {
        filtered[key] = this.filterSensitiveContent(filtered[key]);
      }
    }

    return filtered;
  }

  private async getProjectDirectories(): Promise<string[]> {
    try {
      const entries = await fs.promises.readdir(this.projectsPath, { withFileTypes: true });
      return entries
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .sort();
    } catch (error) {
      throw new Error(`Failed to read projects directory: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async runJQQuery(query: string, data: any[]): Promise<any[]> {
    return new Promise((resolve, reject) => {
      const jq = spawn('jq', ['-c', query], {
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';

      jq.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });

      jq.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      jq.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`jq failed with code ${code}: ${stderr}`));
          return;
        }

        try {
          const results = stdout.trim().split('\n')
            .filter(line => line.trim())
            .map(line => JSON.parse(line));
          resolve(results);
        } catch (parseError) {
          // Handle case where jq returns a single result or empty result
          if (stdout.trim()) {
            try {
              resolve([JSON.parse(stdout.trim())]);
            } catch {
              resolve([stdout.trim()]);
            }
          } else {
            resolve([]);
          }
        }
      });

      jq.on('error', (error) => {
        reject(new Error(`Failed to spawn jq: ${error.message}`));
      });

      // Send data to jq as a single JSON array, not as individual JSONL lines
      const input = JSON.stringify(data);
      jq.stdin.write(input);
      jq.stdin.end();
    });
  }

  async run(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }
}

// Run the server
const server = new MemJQServer();
server.run().catch(console.error);