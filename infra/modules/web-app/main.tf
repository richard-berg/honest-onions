# One Cloud Run service (API and web client) and the job that migrates its database, with the registry their
# image lives in. CI rolls out images; this module owns everything else about them.
variable "project_id" { type = string }
variable "region" { type = string }
variable "service_name" { type = string }
variable "migrate_job_name" { type = string }
variable "migrate_args" { type = list(string) }
variable "repository_id" { type = string }
variable "runtime_account_id" { type = string }
variable "deployer_email" { type = string }
variable "env" { type = map(string) }
variable "secret_env" {
  description = "Environment variable name to Secret Manager secret id, for the service."
  type        = map(string)
}
variable "migrate_secret_env" { type = map(string) }
variable "domain" {
  description = "A hostname to map to the service; empty for none. Its domain must be verified first."
  type        = string
  default     = ""
}
variable "max_instances" {
  type    = number
  default = 1
}

locals {
  # Replaced by the first deploy; `ignore_changes` keeps later applies from putting it back.
  placeholder = "us-docker.pkg.dev/cloudrun/container/hello"
  deployer    = "serviceAccount:${var.deployer_email}"
}

resource "google_artifact_registry_repository" "images" {
  project       = var.project_id
  location      = var.region
  repository_id = var.repository_id
  format        = "DOCKER"

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions { keep_count = 5 }
  }
  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition { older_than = "604800s" }
  }
}

resource "google_service_account" "runtime" {
  project      = var.project_id
  account_id   = var.runtime_account_id
  display_name = "Runtime of ${var.service_name}"
}

resource "google_secret_manager_secret_iam_member" "runtime" {
  for_each  = toset(concat(values(var.secret_env), values(var.migrate_secret_env)))
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.runtime.member
}

resource "google_cloud_run_v2_service" "app" {
  project             = var.project_id
  location            = var.region
  name                = var.service_name
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account = google_service_account.runtime.email
    scaling {
      min_instance_count = 0
      max_instance_count = var.max_instances
    }
    containers {
      image = local.placeholder
      resources {
        limits = { cpu = "1", memory = "512Mi" }
        # Instance-based billing: the in-process job worker keeps running between requests.
        cpu_idle          = false
        startup_cpu_boost = true
      }
      dynamic "env" {
        for_each = var.env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = var.secret_env
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].containers[0].image, client, client_version, scaling]
  }
  depends_on = [google_secret_manager_secret_iam_member.runtime]
}

resource "google_cloud_run_v2_job" "migrate" {
  project             = var.project_id
  location            = var.region
  name                = var.migrate_job_name
  deletion_protection = false

  template {
    template {
      service_account = google_service_account.runtime.email
      max_retries     = 0
      timeout         = "600s"
      containers {
        image = local.placeholder
        args  = var.migrate_args
        dynamic "env" {
          for_each = var.migrate_secret_env
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value
                version = "latest"
              }
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image, client, client_version]
  }
  depends_on = [google_secret_manager_secret_iam_member.runtime]
}

resource "google_cloud_run_v2_service_iam_member" "public" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.app.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# What CI may do: push an image, roll it out, run the migration. It reads no secret.
resource "google_artifact_registry_repository_iam_member" "deployer" {
  project    = var.project_id
  location   = var.region
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = local.deployer
}

resource "google_cloud_run_v2_service_iam_member" "deployer" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.app.name
  role     = "roles/run.developer"
  member   = local.deployer
}

resource "google_cloud_run_v2_job_iam_member" "deployer" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.migrate.name
  role     = "roles/run.developer"
  member   = local.deployer
}

# Waiting on a rollout reads operations, which belong to the project, not to the service or the job.
resource "google_project_iam_member" "deployer_viewer" {
  project = var.project_id
  role    = "roles/run.viewer"
  member  = local.deployer
}

resource "google_service_account_iam_member" "deployer_acts_as_runtime" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = local.deployer
}

resource "google_cloud_run_domain_mapping" "app" {
  count    = var.domain == "" ? 0 : 1
  project  = var.project_id
  location = var.region
  name     = var.domain
  metadata { namespace = var.project_id }
  spec { route_name = google_cloud_run_v2_service.app.name }
}

output "url" { value = google_cloud_run_v2_service.app.uri }
output "dns_records" {
  value = flatten([for m in google_cloud_run_domain_mapping.app : m.status[0].resource_records])
}
