import { ApplicationCommandType, SlashCommandBuilder, type GuildApplicationCommandManager } from 'discord.js'

export const commands = [
  new SlashCommandBuilder().setName('enable')
    .setDescription('自分のU-IDを登録して同期を有効化します。状態公開・監査ログ・フレンド申請または承認に同意します')
    .addStringOption(o => o.setName('id').setDescription('自分のResoniteユーザーID（U-から始まるID）').setRequired(true)),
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
