import { ApplicationCommandType, SlashCommandBuilder, type GuildApplicationCommandManager } from 'discord.js'

export const commands = [
  new SlashCommandBuilder().setName('enable')
    .setDescription('ユーザー名かU-IDで同期を有効化します。状態公開・監査ログ・フレンド申請または承認に同意します')
    .addStringOption(o => o.setName('username').setDescription('自分のResoniteユーザー名（完全一致、idとは併用不可）'))
    .addStringOption(o => o.setName('id').setDescription('自分のResoniteユーザーID（U-から始まるID、usernameとは併用不可）')),
  new SlashCommandBuilder().setName('status').setDescription('自分のResoniteの登録と同期状態を確認'),
  new SlashCommandBuilder().setName('disable').setDescription('Resoniteの同期を解除して表示ロールを外す')
]

export async function registerCommands(manager: GuildApplicationCommandManager) {
  for (const command of commands) await manager.create(command)
  // Retire only the old slash command once all three replacements are registered.
  const current = await manager.fetch()
  const legacy = current.find(c => c.type === ApplicationCommandType.ChatInput && c.name === 'resonite-sync')
  if (legacy) await manager.delete(legacy.id)
}
