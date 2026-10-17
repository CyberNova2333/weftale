#!/usr/bin/env node
/**
 * 创建 EdgeOne Makers 项目并绑定自定义域名。
 *
 * 只做两件事：
 *   1. 按名称查找项目，不存在就创建（直接上传类型）；
 *   2. 确保自定义域名已绑定，并打印绑定状态与 DNS 所需记录。
 *
 * 不修改 DNS，不打印 API Token。DNS 由仓库主在域名服务商处自行配置。
 *
 * 环境变量：
 *   MAKERS_API_TOKEN      必填，EdgeOne Makers API Token（脚本任务从密钥仓库注入）
 *   EDGEONE_PROJECT_NAME  可选，默认 adv-framework-docs
 *   EDGEONE_DOMAIN        可选，默认 framework.madoka-realms.top
 *   EDGEONE_REGION        可选，china（默认）或 global
 */

const TOKEN = process.env.MAKERS_API_TOKEN
const PROJECT_NAME = process.env.EDGEONE_PROJECT_NAME || 'adv-framework-docs'
const DOMAIN = process.env.EDGEONE_DOMAIN || 'framework.madoka-realms.top'
const REGION = process.env.EDGEONE_REGION || 'china'

const ENDPOINTS = {
  china: 'https://pages-api.cloud.tencent.com/v1',
  global: 'https://pages-api.edgeone.ai/v1',
}

if (!TOKEN) {
  console.error('MAKERS_API_TOKEN 为空：脚本任务没有读到密钥仓库里的 Token。')
  process.exit(2)
}

/** 调用 Makers OpenAPI。返回 Data.Response 或 Data，失败抛出不含凭据的错误。 */
async function call(action, body = {}, region = REGION) {
  const endpoint = ENDPOINTS[region] || ENDPOINTS.china
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({ Action: action, ...body }),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`${action} 返回的不是 JSON（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    throw new Error(`${action} HTTP ${response.status}：${payload.Message || '请求失败'}`)
  }
  if (payload.Code !== 0) {
    const error = new Error(`${action} 返回 Code=${payload.Code}：${payload.Message || ''}`)
    error.code = payload.Code
    throw error
  }
  const data = payload.Data?.Response ?? payload.Data ?? payload
  // 部分 Makers 接口把业务错误放在 Data.Response.Error 里，顶层 Code 仍是 0。
  if (data && data.Error) {
    const error = new Error(`${action} 返回错误：${data.Error.Code || ''} ${data.Error.Message || ''}`)
    error.code = data.Error.Code
    throw error
  }
  return data
}

/** 先查名称过滤；平台若忽略 Filters，再在完整列表里按名称找。 */
async function findProject(region) {
  const filtered = await call(
    'DescribePagesProjects',
    {
      Filters: [{ Name: 'Name', Values: [PROJECT_NAME] }],
      Offset: 0,
      Limit: 10,
    },
    region,
  )
  const direct = (filtered.Projects || []).find((project) => project.Name === PROJECT_NAME)
  if (direct) return direct

  for (let offset = 0; offset < 500; offset += 100) {
    const page = await call('DescribePagesProjects', { Offset: offset, Limit: 100 }, region)
    const projects = page.Projects || []
    const hit = projects.find((project) => project.Name === PROJECT_NAME)
    if (hit) return hit
    if (projects.length < 100) break
  }
  return undefined
}

async function ensureProject(region) {
  let project = await findProject(region)
  if (project) {
    console.log(`项目已存在：${PROJECT_NAME}（${project.ProjectId}）`)
    return project
  }

  console.log(`项目不存在，创建：${PROJECT_NAME}`)
  const created = await call(
    'CreatePagesProject',
    {
      Name: PROJECT_NAME,
      Provider: 'Upload',
      Channel: 'Custom',
      Source: 'sdk',
    },
    region,
  )
  const projectId = String(created.ProjectId || created.ProjectID || '')
  if (!projectId) throw new Error('创建项目成功但响应里没有 ProjectId')

  // 创建后回读完整模型，拿 PresetDomain。
  const listed = await call(
    'DescribePagesProjects',
    {
      Filters: [{ Name: 'ProjectId', Values: [projectId] }],
      Offset: 0,
      Limit: 10,
    },
    region,
  )
  project = (listed.Projects || []).find((item) => item.ProjectId === projectId) || {
    ProjectId: projectId,
    Name: PROJECT_NAME,
  }
  console.log(`项目已创建：${PROJECT_NAME}（${projectId}）`)
  return project
}

async function listDomains(projectId, region) {
  const data = await call(
    'DescribePagesZoneCustomDomains',
    { ProjectId: projectId, Offset: 0, Limit: 50 },
    region,
  )
  return data.PagesDomains || data.Domains || (Array.isArray(data) ? data : [])
}

async function ensureDomain(projectId, region) {
  const domains = await listDomains(projectId, region)
  const existing = domains.find(
    (item) => item.Domain === DOMAIN || item.DomainName === DOMAIN || item.Name === DOMAIN,
  )
  if (existing) {
    console.log(`自定义域名已绑定：${DOMAIN}`)
    return existing
  }

  console.log(`绑定自定义域名：${DOMAIN}`)
  const created = await call(
    'CreatePagesZoneCustomDomain',
    { ProjectId: projectId, Domain: DOMAIN },
    region,
  )
  return created
}

function printDns(project, domainRecord, domains) {
  const preset = project.PresetDomain || project.PresetDomainName || ''
  const record = domainRecord || {}
  const cname =
    record.Cname ||
    record.CnameTarget ||
    record.CnameValue ||
    record.CurrentCname ||
    domains.find((item) => item.Domain === DOMAIN || item.DomainName === DOMAIN)?.Cname ||
    ''

  console.log('')
  console.log('=== EdgeOne Makers 绑定结果 ===')
  console.log(`项目名称：${PROJECT_NAME}`)
  console.log(`项目 ID：${project.ProjectId || ''}`)
  if (preset) console.log(`默认域名：${preset}`)
  console.log(`自定义域名：${DOMAIN}`)
  if (record.Status) console.log(`绑定状态：${record.Status}`)
  if (cname) console.log(`CNAME 目标：${cname}`)
  if (record.ZoneId) console.log(`Zone ID：${record.ZoneId}`)

  if (!cname) {
    console.log('')
    console.log('域名记录（供核对；字段以控制台为准）：')
    console.log(JSON.stringify(record, null, 2))
  }

  const verification = record.OwnershipVerification
  const dnsVerification = verification?.DnsVerification
  if (dnsVerification) {
    console.log('')
    console.log('域名归属验证记录（如控制台要求）：')
    console.log(`  类型：${dnsVerification.RecordType || 'TXT'}`)
    console.log(`  主机记录：${dnsVerification.Subdomain || '_dnsauth'}`)
    console.log(`  记录值：${dnsVerification.RecordValue || dnsVerification.Value || ''}`)
  }

  console.log('')
  console.log('提醒：本脚本不改 DNS。请在域名服务商处按上面的 CNAME 目标配置，再等待证书签发。')
}

async function main() {
  let region = REGION
  let project
  try {
    project = await ensureProject(region)
  } catch (error) {
    if (error.code === 105 && REGION === 'china') {
      console.log('中国区端点返回 Token error，改试国际区端点。')
      region = 'global'
      project = await ensureProject(region)
    } else {
      throw error
    }
  }

  const created = await ensureDomain(project.ProjectId, region)
  const domains = await listDomains(project.ProjectId, region)
  const record =
    domains.find(
      (item) => item.Domain === DOMAIN || item.DomainName === DOMAIN || item.Name === DOMAIN,
    ) ||
    (created && (created.Domain || created.DomainName ? created : undefined)) ||
    {}
  printDns(project, record, domains)
}

main().catch((error) => {
  console.error(`绑定失败：${error.message}`)
  process.exit(1)
})
