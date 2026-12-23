import { ApplicationCommandType, PermissionFlagsBits, SlashCommandBuilder, type GuildApplicationCommandManager } from 'discord.js'

export const commands = [
  new SlashCommandBuilder().setName('enable')
    .setDescription('サーバー内でのResonite名・Discordとの紐付け・状態の公開・監査ログ・フレンド申請または承認に同意して同期を開始（引数なしで再開）')
    .addStringOption(o => o.setName('username').setDescription('自分のResoniteユーザー名（完全一致、idとは併用不可）'))
    .addStringOption(o => o.setName('id').setDescription('自分のResoniteユーザーID（U-から始まるID、usernameとは併用不可）')),
  new SlashCommandBuilder().setName('list').setDescription('同期中のResoniteユーザーとDiscordメンバーの対応、オンライン状態を表示')
    .addIntegerOption(o => o.setName('page').setDescription('ページ番号（省略時は1）').setMinValue(1)),
  new SlashCommandBuilder().setName('status').setDescription('自分の同期状態を確認'),
  new SlashCommandBuilder().setName('disable').setDescription('同期を停止してロールを外す'),
  new SlashCommandBuilder().setName('debug').setDescription('管理者用：同期の診断情報を確認')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addUserOption(o => o.setName('member').setDescription('調べるメンバー（省略時は自分）')),
  new SlashCommandBuilder().setName('debug-list').setDescription('管理者用：登録者ごとの同期判定と状態要求・通知受信・最終同期の時刻を一覧表示')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addIntegerOption(o => o.setName('page').setDescription('ページ番号（省略時は1）').setMinValue(1))
]

export async function registerCommands(manager: GuildApplicationCommandManager) {
  for (const command of commands) await manager.create(command)
  // Only remove retired slash commands after all replacements are registered.
  const current = await manager.fetch()
  for (const command of current.values()) {
    if (command.type === ApplicationCommandType.ChatInput &&
        ['resonite-sync', 'online'].includes(command.name)) await manager.delete(command.id)
  }
}
