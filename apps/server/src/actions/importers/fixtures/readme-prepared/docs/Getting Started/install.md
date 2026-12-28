---
title: Install the agent
description: Run Acme Relay on one machine.
deprecated: false
hidden: false
icon: rocket
metadata:
  title: Install Acme Relay
  description: How to install the agent.
  robots: index
---

Your key is `YOUR_API_KEY`.

<Info>
  ### Before you start

  You need an API key.
</Info>

<Warning>

**Keep the key private**

Never commit it.

</Warning>

<Danger>

**Do not skip backups**

</Danger>

<CodeGroup>

```shell npm
npm install relay
```

```shell pnpm
pnpm add relay
```

</CodeGroup>

<Image src="https://files.readme.io/1a2b3c-dashboard.png" alt="Agent dashboard" caption="The dashboard" align="center" />

![Settings](https://files.readme.io/4d5e6f-settings.png)

## Check the agent

See [retries](/webhooks/retries#back-off) and [limits](/limits).
