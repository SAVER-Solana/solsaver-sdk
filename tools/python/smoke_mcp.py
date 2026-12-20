"""Verify the local stdio handshake and deny an unapproved address, without network traffic."""
import asyncio
import sys
from pathlib import Path
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def main():
    params = StdioServerParameters(command=sys.executable, args=[str(Path(__file__).with_name('server.py'))])
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as client:
            await client.initialize()
            tools = await client.list_tools()
            assert [t.name for t in tools.tools] == ['check_solana_rent']
            result = await client.call_tool('check_solana_rent', {'address': 'denied'})
            assert 'ADDRESS_NOT_ENABLED' in str(result.content)


if __name__ == '__main__':
    asyncio.run(main())
