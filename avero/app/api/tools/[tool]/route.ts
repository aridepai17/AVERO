import { NextResponse } from 'next/server';
import { verifyAgentToken } from '@/lib/agent-token';
import { executeAgentTool, isToolName } from '@/lib/agent-tools';

export async function POST(
    request: Request,
    { params }: { params: Promise<{ tool: string }> },
): Promise<NextResponse> {
    const { tool } = await params;
    if (!isToolName(tool)) {
        return NextResponse.json({ error: 'Unknown tool' }, { status: 404 });
    }

    const authHeader = request.headers.get('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const claims = token ? verifyAgentToken(token) : null;
    if (!claims) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let body: Record<string, unknown> = {};
    try {
        const parsed: unknown = await request.json();
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            body = parsed as Record<string, unknown>;
        }
    } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    try {
        const result = await executeAgentTool(tool, body, token, claims);
        return NextResponse.json(result);
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Tool execution failed';
        return NextResponse.json({ error: message }, { status: 400 });
    }
}
