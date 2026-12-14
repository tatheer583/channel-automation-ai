import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { rename, stat } from 'node:fs/promises'

const execute = promisify(execFile)
async function runClient(tool, args) {
  try {
    const result = await execute(tool, args, {
      timeout: 3600000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    })
    return result.stdout
  } catch (err) {
    // CLI diagnostics can include private session information. Keep those out of jobs.
    throw new Error(
      tool +
        ' failed (' +
        (err.code || 'timeout') +
        '). Check the local tool installation, sign-in, quota and generation history before resuming.',
    )
  }
}

export async function generateWithGoogleTool(job, source, save, run = runClient) {
  const tmp = path.resolve(source + '.pending.mp4')
  if (job.mode === 'flow') {
    await run('gflow', [
      'video',
      't2v',
      '--model',
      'omni-1.2',
      '--duration',
      '15',
      '--aspect',
      '9:16',
      '--out-file',
      tmp,
      '--',
      job.copy.visual,
    ])
  } else {
    if (!job.notebookId) {
      const result = JSON.parse(await run('notebooklm', ['create', 'Channel studio ' + job.id, '--json']))
      job.notebookId = result.notebook?.id || result.id
      if (!job.notebookId) throw new Error('NotebookLM returned no notebook ID.')
      save()
    }
    const scope = ['-n', job.notebookId]
    if (!job.sourceAdded) {
      await run('notebooklm', [
        'source',
        'add',
        ...scope,
        '--type',
        'text',
        '--',
        'Production brief: ' + job.topic + '\n' + job.copy.script + '\n' + job.copy.visual,
      ])
      job.sourceAdded = true
      save()
    }
    if (!job.artifactId) {
      const result = JSON.parse(
        await run('notebooklm', [
          'generate',
          'video',
          ...scope,
          '--format',
          'short',
          '--json',
          '--',
          'Illustrate this narration: ' + job.copy.script,
        ]),
      )
      job.artifactId = result.task_id || result.artifact_id
      if (!job.artifactId) throw new Error('NotebookLM returned no video ID.')
      save()
    }
    await run('notebooklm', ['artifact', 'wait', job.artifactId, ...scope, '--timeout', '3300'])
    await run('notebooklm', ['download', 'video', tmp, ...scope, '--force', '--artifact', job.artifactId])
  }
  if (!(await stat(tmp)).size) throw new Error('The Google tool returned an empty video.')
  await rename(tmp, source)
}
