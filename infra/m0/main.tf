# The M0 instance. Applied by hand (docs/runbook.md); CI only rolls out images.
terraform {
  required_version = ">= 1.10"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
  }
  backend "gcs" {
    bucket = "honest-onions-tofu-state"
    prefix = "m0"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

variable "project_id" { type = string }
variable "region" { type = string }
variable "github_repository_id" { type = string }
variable "base_url" {
  description = "The origin people use: sign-in refuses any other."
  type        = string
}
variable "domain" {
  type    = string
  default = ""
}
variable "llm_conversion_model" {
  description = "provider:model for recipe conversion; empty until the eval picks one (issue 162)."
  type        = string
  default     = ""
}
variable "llm_monthly_cap_usd" {
  type    = number
  default = 10
}

locals {
  conversion = var.llm_conversion_model != ""
}

resource "google_project_service" "apis" {
  for_each = toset([
    "artifactregistry.googleapis.com", "cloudresourcemanager.googleapis.com", "cloudscheduler.googleapis.com",
    "iam.googleapis.com", "iamcredentials.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com",
    "siteverification.googleapis.com", "sts.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

module "github_deploy" {
  source               = "../modules/github-deploy"
  project_id           = var.project_id
  account_id           = "github-deploy"
  pool_id              = "github"
  provider_id          = "honest-onions"
  github_repository_id = var.github_repository_id
  depends_on           = [google_project_service.apis]
}

module "web_app" {
  source             = "../modules/web-app"
  project_id         = var.project_id
  region             = var.region
  service_name       = "hon-app"
  migrate_job_name   = "hon-migrate"
  migrate_args       = ["node", "src/migrate.ts"]
  repository_id      = "hon"
  runtime_account_id = "hon-runtime"
  deployer_email     = module.github_deploy.email
  domain             = var.domain
  env = merge(
    { BASE_URL = var.base_url },
    local.conversion ? {
      LLM_CONVERSION_MODEL = var.llm_conversion_model
      LLM_MONTHLY_CAP_USD  = tostring(var.llm_monthly_cap_usd)
    } : {},
  )
  secret_env = merge(
    {
      DATABASE_URL        = "database-url"
      WORKER_DATABASE_URL = "database-migrator-url"
      BETTER_AUTH_SECRET  = "better-auth-secret"
    },
    local.conversion ? { OPENROUTER_API_KEY = "openrouter-api-key" } : {},
  )
  migrate_secret_env = { WORKER_DATABASE_URL = "database-migrator-url" }
  depends_on         = [google_project_service.apis]
}

module "db_backup" {
  source        = "../modules/db-backup"
  project_id    = var.project_id
  region        = var.region
  name          = "hon-backup"
  bucket_name   = "${var.project_id}-db-dumps"
  url_secret_id = "database-backup-url"
  image         = "postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5"
  depends_on    = [google_project_service.apis]
}

output "url" { value = module.web_app.url }
output "dns_records" { value = module.web_app.dns_records }
output "workload_identity_provider" { value = module.github_deploy.provider_name }
