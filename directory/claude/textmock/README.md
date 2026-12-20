# Textmock conversation links

Make a fictional text conversation that opens as an editable copy in [Textmock](https://textmock.com). This package contains a coding-agent skill.

## Make your first link

Ask your agent for a short fictional conversation as a Textmock link. It writes the conversation as JSON and encodes it into a `https://textmock.com/s#` link. Open the link and choose **Make a Copy**. Edit the conversation, then choose **Save Image** or **Make Video**. Creating the link and viewing its preview change no saved conversation. Making a copy follows Textmock's usual conversation limit: free use keeps one conversation and adds a badge to exports; Pro allows more conversations and removes the badge.

Write both sides of a one-to-one conversation and choose who sends each line. A link holds up to 120 messages of up to 4,000 characters each. Use the app's agent interface for groups, photos, attachments and rendering.

The link carries the conversation in the fragment after `#`, which browsers omit from navigation requests. Anyone with the complete link can read it. Keep full links out of logs when they contain private material.

Read [Use Textmock from an agent](https://textmock.com/docs/agents) for browser API examples. The [conversation format](https://textmock.com/docs/conversation-format) describes the full document. The MIT license covers this skill. The Textmock application has its own terms.
