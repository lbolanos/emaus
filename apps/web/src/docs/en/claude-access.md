# Connect Claude

This section explains how to give your Claude access to Emaús, so it can consult and operate the retreats where you are an administrator.

## What it is

Emaús can connect with your Claude, in Claude Code or in claude.ai, so that it consults the information of your retreats and performs on them the operations you ask for. Claude works with **your own permissions**: whatever you cannot do on the web, it cannot do either.

## Who can use it

Superadmins and retreat administrators. If your account does not have that role, the page will tell you it is not available.

If you stop being an administrator, your tokens stop working without anyone having to revoke them.

## If the page says it is not enabled yet

The feature is already installed, but whoever runs the site has not turned it on yet. There is nothing for you to do: once it is enabled, this same page will let you create your token.

## Creating a token

A token is the key that identifies your account when Claude connects. To create one:

1. Go to **Settings → Claude access**.
2. Type a **name** that tells you which program or device it belongs to.
3. Choose the **scope**:
   - **Read only**: Claude only consults information.
   - **Read and write**: it can also record payments, move walkers between tables, assign beds, etc.
4. Choose the **expiration**: 30 or 90 days.
5. Click **Create token** and **copy it right then**: for security, it is shown only once.

You can have up to 10 active tokens. If you need another one, revoke one first.

## Connecting it to Claude

In **Claude Code**, run this command in the terminal with your token:

```bash
claude mcp add --transport http emaus https://emaus.cc/api/mcp --header "Authorization: Bearer <your-token>"
```

In **claude.ai**, add a custom connector with the address `https://emaus.cc/api/mcp` and the same header.

The address is on the page, with a button to copy it.

## What it can and cannot do

**It can** consult participants, tables, beds, payments, debts, inventory, the minute-by-minute schedule, tasks, service teams and message templates. With a write token it can also record and correct payments, move walkers between tables, assign beds, and update the inventory, the minute-by-minute schedule and the tasks.

**It cannot** delete anything, manage users or roles, or send emails or WhatsApp messages. If you ask it for a WhatsApp message, it writes it and gives you the link so that you send it from your phone.

It never sees health data or emergency contacts of the walkers, even when your account can see them on the web.

Every change it makes is recorded in the audit trail, marked as made from Claude.

## Privacy

When you use this connection, the participant data that Claude consults leaves Emaús and passes through the servers of Anthropic, the company that makes Claude. Connect it only if that is right for your community.

## Take care of the token

- Do not share it: whoever holds it gets in with your permissions.
- In a Claude Team or Enterprise organization, all of its members can use the same token.
- Changing your password revokes all your tokens.
- To cut the access right away, click **Revoke** in the list: the next call from Claude gets an error.

## Limits

Claude can make 60 calls per minute with your account. If it answers that there are too many requests, wait a minute and ask again.

## If something does not work

- **"Invalid, expired or revoked token"**: the token expired or you revoked it. Create a new one and connect it again.
- **"You do not have permission for this in this retreat"**: Claude has your permissions. Ask an administrator of the retreat to grant them to you first.
- **The page cannot load its settings**: the server could not be reached. Reload it in a moment.
