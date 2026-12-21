# A nightly `pg_dump` to a bucket, so a restore doesn't depend on the database host's history window.
variable "project_id" { type = string }
variable "region" { type = string }
variable "name" { type = string }
variable "bucket_name" { type = string }
variable "url_secret_id" {
  description = "Secret holding a connection string that can read every table, row-level security included."
  type        = string
}
variable "image" {
  description = "A Postgres image at least as new as the server."
  type        = string
}
variable "schedule" {
  type    = string
  default = "17 8 * * *"
}
variable "retention_days" {
  type    = number
  default = 30
}

resource "google_storage_bucket" "dumps" {
  project                     = var.project_id
  location                    = var.region
  name                        = var.bucket_name
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  lifecycle_rule {
    condition { age = var.retention_days }
    action { type = "Delete" }
  }
}

resource "google_service_account" "backup" {
  project      = var.project_id
  account_id   = var.name
  display_name = "Nightly database dump"
}

resource "google_storage_bucket_iam_member" "backup" {
  bucket = google_storage_bucket.dumps.name
  role   = "roles/storage.objectUser"
  member = google_service_account.backup.member
}

resource "google_secret_manager_secret_iam_member" "backup" {
  project   = var.project_id
  secret_id = var.url_secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.backup.member
}

resource "google_cloud_run_v2_job" "backup" {
  project             = var.project_id
  location            = var.region
  name                = var.name
  deletion_protection = false

  template {
    template {
      service_account = google_service_account.backup.email
      max_retries     = 1
      timeout         = "900s"
      volumes {
        name = "dumps"
        gcs { bucket = google_storage_bucket.dumps.name }
      }
      containers {
        image   = var.image
        command = ["bash", "-c"]
        args = [
          "set -euo pipefail; f=$(date -u +%Y-%m-%dT%H%M%SZ).dump; pg_dump --no-password -Fc -d \"$DATABASE_URL\" -f /tmp/$f; cp /tmp/$f /dumps/$f; echo wrote $f"
        ]
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = var.url_secret_id
              version = "latest"
            }
          }
        }
        # The connection string asks to verify the server's certificate against the system's roots.
        env {
          name  = "PGSSLROOTCERT"
          value = "system"
        }
        volume_mounts {
          name       = "dumps"
          mount_path = "/dumps"
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [client, client_version]
  }
  depends_on = [google_secret_manager_secret_iam_member.backup, google_storage_bucket_iam_member.backup]
}

resource "google_cloud_run_v2_job_iam_member" "scheduler" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.backup.name
  role     = "roles/run.invoker"
  member   = google_service_account.backup.member
}

resource "google_cloud_scheduler_job" "backup" {
  project   = var.project_id
  region    = var.region
  name      = var.name
  schedule  = var.schedule
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/${google_cloud_run_v2_job.backup.id}:run"
    oauth_token { service_account_email = google_service_account.backup.email }
  }
}
