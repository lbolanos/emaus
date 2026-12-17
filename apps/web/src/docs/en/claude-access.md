# Connect Claude

This section explains how to give your AI assistant access to Emaús, so it can consult and operate the retreats where you are an administrator.

## What it is

Emaús can connect with your AI assistant, Claude or ChatGPT, so that it consults the information of your retreats and performs on them the operations you ask for. The assistant works with **your own permissions**: whatever you cannot do on the web, it cannot do either.

## Who can use it

Superadmins and retreat administrators. If your account does not have that role, the page will tell you it is not available.

If you stop being an administrator, your tokens stop working without anyone having to revoke them.

## If the page says it is not enabled yet

The feature is already installed, but whoever runs the site has not turned it on yet. There is nothing for you to do: once it is enabled, this same page will let you create your token.

## Creating a token

A token is the key that identifies your account when the assistant connects. To create one:

1. Go to **Settings → Claude access**.
2. Type a **name** that tells you which program or device it belongs to.
3. Choose the **scope**:
   - **Read only**: the assistant only consults information.
   - **Read and write**: it can also record payments, move walkers between tables, assign beds, etc.
4. Choose the **expiration**: 30 or 90 days.
5. Read the **usage rule** and tick the box that says you accept it. Without it, the button stays off.
6. Click **Create token** and **copy it right then**: for security, it is shown only once.

You can have up to 10 active tokens. If you need another one, revoke one first.

## Usage rule

Every token comes from accepting these four rules. What the provider does with the data depends on the account you connect with, and that account is yours, not Emaús's:

1. Connect only with accounts where the provider does not train on the data. Anthropic: API, Team or Enterprise, or Pro or Max with model improvement turned off; never the Free plan. OpenAI: a Business or Enterprise workspace.
2. Only with Claude and with ChatGPT. Do not use another assistant or another model provider, even if the program is Claude Code.
3. Do not use Claude Code's `/feedback`, `/bug` or `/share` in sessions with participant data: they upload the conversation.
4. Use your own computer, with a lock screen: Claude Code keeps the conversation there for 30 days.

## Connecting it

The address is always `https://emaus.cc/api/mcp`. It is on the page, with a button to copy it.

### Claude Code

Run this command in the terminal with your token:

```bash
claude mcp add --scope user --transport http emaus https://emaus.cc/api/mcp --header "Authorization: Bearer <your-token>"
```

Then open Claude Code and type `/mcp`: `emaus` should show up as connected.

### Claude (claude.ai, desktop and mobile)

1. Go to **Connectors** and click **+ Add**.
2. Choose **Add custom connector** and paste the address `https://emaus.cc/api/mcp`.
3. Check the name and, under **Sign-in method**, choose **API key**.
4. Paste your token and leave **Authorization: Bearer**: Claude adds the word "Bearer" for you.
5. Click **Add**.

To use it in a chat, click the **+** button in the lower corner, open **Connectors** and turn it on. The desktop app and the mobile app use the same connectors as your account; on mobile, installing connectors is still in beta.

On Claude Team or Enterprise the organization's owner adds it: **Organization settings → Connectors → Add → Custom → Web**. Each user then clicks **Connect**.

### ChatGPT

According to OpenAI, connections to your own MCP servers require a Business, Enterprise or Edu plan, on the web.

1. Go to **Plugins**, click the **+** button and choose **Add custom MCP server**. If your workspace still uses the older path, it is **Workspace settings → Apps → Create**.
2. Type a name and, under **Connection**, paste the address `https://emaus.cc/api/mcp`.
3. Under authentication choose **API key**. Leave the header name as `Authorization` and type `Bearer ` followed by your token as the value.
4. Tick **I understand and want to continue** and click **Create as a plugin**. Depending on the workspace, an administrator has to publish it.
5. Start a new conversation, type `@` and choose the plugin. To ask for something that needs fresh data, mention it again with `@`.

## What it can and cannot do

**It can** consult participants, tables, beds, payments, debts, inventory, the minute-by-minute schedule, tasks, service teams and message templates. With a write token it can also record and correct payments, move walkers between tables, assign beds, and update the inventory, the minute-by-minute schedule and the tasks.

**It cannot** delete anything, manage users or roles, or send emails or WhatsApp messages. If you ask it for a WhatsApp message, it writes it and gives you the link so that you send it from your phone.

It never sees health data or emergency contacts of the walkers, even when your account can see them on the web.

Every change it makes is recorded in the audit trail, marked as made from the assistant.

## Privacy

When you use this connection, the participant data that the assistant consults leaves Emaús and goes to the provider you connected with: Anthropic PBC, the US company that makes Claude, or OpenAI OpCo, LLC, which makes ChatGPT. Both process it outside Mexico under their own privacy policy. Connect it only if that is right for your community.

## When someone does not want their data used

The privacy notice says a person can ask for assistants not to be used with their data. If they ask you, open their record and click **Do not use with AI assistants**. While the mark stays, no assistant can operate any retreat that person is enrolled in: it will tell you the retreat is worked from the web. The "Claude access" page lists those retreats.

Only you can remove the mark, from the record. Do it only if the person changed their mind or the mark was a mistake.

## Take care of the token

- Do not share it: whoever holds it gets in with your permissions.
- In a Claude Team or Enterprise organization, all of its members can use the same token.
- Changing your password revokes all your tokens.
- To cut the access right away, click **Revoke** in the list: the next call from the assistant gets an error.

## Limits

The assistant can make 60 calls per minute with your account. If it answers that there are too many requests, wait a minute and ask again.

## If something does not work

- **"Invalid, expired or revoked token"**: the token expired or you revoked it. Create a new one and connect it again.
- **"You do not have permission for this in this retreat"**: the assistant has your permissions. Ask an administrator of the retreat to grant them to you first.
- **"This retreat cannot be operated from the assistant"**: someone in that retreat asked that their data not be used with AI assistants. Work that retreat from the web. If the mark was a mistake, remove it from that person's record.
- **The page cannot load its settings**: the server could not be reached. Reload it in a moment.
