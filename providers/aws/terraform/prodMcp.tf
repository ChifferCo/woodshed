# The guarded network: production debugging through production MCP servers (console/mcpServers.mjs, README.md "Production
# access", var.prod_mcp) and sessions locked down by choice (README.md, "Locking sessions down", var.session_lockdown),
# which is what makes it. Only with one of them. A Fargate task keeps the security groups it started with, so a session that may use production starts
# on a network of its own, before it is ever tainted: subnets with no route out, and a security group that reaches the
# base box (the console's session API and egress proxy, Mongo, the shared services), RDS and the AWS endpoints Fargate
# itself needs, and nothing else. All its traffic to the internet goes through the console's egress proxy, which lets an
# untainted session go anywhere and a tainted one only to its organization's private GitHub repos. The taint is the
# console's to hold: nothing about this network changes when a session is tainted.
#
# Not covered here: the VPC's own DNS resolver, which no security group filters, answers a guarded session too (see
# README.md for what closing it would take).

locals {
  prod_mcp = var.prod_mcp != null
  # The guarded network below is built for production debugging (prod_mcp) and for locking sessions down by choice
  # (session_lockdown): either one needs it, and it is the same network whichever asked.
  guarded = local.prod_mcp || var.session_lockdown
  # Fargate pulls the image (and its SOCI index), writes the log stream and reads the task's secrets through the task's
  # own network interface: with no route out, through these.
  guarded_endpoints = local.guarded ? toset(["ecr.api", "ecr.dkr", "logs", "secretsmanager"]) : toset([])
}

resource "aws_subnet" "guarded" {
  count = local.guarded ? 2 : 0

  vpc_id                  = aws_vpc.main.id
  cidr_block              = cidrsubnet(aws_vpc.main.cidr_block, 8, count.index + 11)
  availability_zone       = local.azs[count.index]
  map_public_ip_on_launch = false

  tags = { Name = "${local.p}-guarded-${count.index + 1}" }
}

# The VPC's own routes and the S3 endpoint's, and no internet gateway.
resource "aws_route_table" "guarded" {
  count = local.guarded ? 1 : 0

  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.p}-guarded" }
}

resource "aws_route_table_association" "guarded" {
  count = local.guarded ? 2 : 0

  subnet_id      = aws_subnet.guarded[count.index].id
  route_table_id = aws_route_table.guarded[0].id
}

resource "aws_security_group" "guarded_sessions" {
  count = local.guarded ? 1 : 0

  name        = "${local.p}-guarded-sessions"
  description = "Sessions that may use production: out only to the base box, RDS and AWS endpoints"
  vpc_id      = aws_vpc.main.id
}

resource "aws_security_group" "endpoints" {
  count = local.guarded ? 1 : 0

  name        = "${local.p}-endpoints"
  description = "VPC interface endpoints for ECR, CloudWatch Logs and Secrets Manager"
  vpc_id      = aws_vpc.main.id
}

# The endpoints' private DNS answers for the whole VPC, so the base box and the other sessions reach them too.
resource "aws_vpc_security_group_ingress_rule" "endpoints" {
  for_each = local.guarded ? {
    guarded  = aws_security_group.guarded_sessions[0].id
    sessions = aws_security_group.sessions.id
    base_box = aws_security_group.base_box.id
  } : {}

  security_group_id            = aws_security_group.endpoints[0].id
  description                  = "HTTPS from ${each.key}"
  referenced_security_group_id = each.value
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

# What the endpoints let through: this account's own ECR repositories, log groups and secrets, and nothing of another
# account's, so AWS keys a session might be handed (by a prompt injection, say) cannot write out through them. Every
# action Fargate's pull, log writes and secret reads make names a resource, so aws:ResourceAccount is set on each, but
# ecr:GetAuthorizationToken, which names none (its service reference lists no resource, so the key would be missing and
# refuse it).
data "aws_iam_policy_document" "guarded_endpoint" {
  for_each = local.guarded_endpoints

  statement {
    sid = "ThisAccountOnly"
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    actions   = ["*"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "aws:ResourceAccount"
      values   = [local.account_id]
    }
  }

  dynamic "statement" {
    for_each = each.key == "ecr.api" ? [1] : []
    content {
      sid = "EcrToken"
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      actions   = ["ecr:GetAuthorizationToken"]
      resources = ["*"]
    }
  }
}

resource "aws_vpc_endpoint" "guarded" {
  for_each = local.guarded_endpoints

  vpc_id              = aws_vpc.main.id
  service_name        = "com.amazonaws.${var.region}.${each.key}"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = aws_subnet.guarded[*].id
  security_group_ids  = [aws_security_group.endpoints[0].id]
  private_dns_enabled = true
  policy              = data.aws_iam_policy_document.guarded_endpoint[each.key].json

  tags = { Name = "${local.p}-${each.key}" }
}

# The S3 endpoint reads ECR's image layers alone: the bucket AWS keeps them in for this region, as ECR's docs give it.
data "aws_iam_policy_document" "guarded_s3" {
  count = local.guarded ? 1 : 0

  statement {
    sid = "EcrLayersOnly"
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::prod-${var.region}-starport-layer-bucket/*"]
  }
}

# ECR's image layers are in S3: a gateway endpoint, which costs nothing, on the guarded route table alone.
resource "aws_vpc_endpoint" "s3" {
  count = local.guarded ? 1 : 0

  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.guarded[0].id]
  policy            = data.aws_iam_policy_document.guarded_s3[0].json

  tags = { Name = "${local.p}-s3" }
}

data "aws_ec2_managed_prefix_list" "s3" {
  count = local.guarded ? 1 : 0
  name  = "com.amazonaws.${var.region}.s3"
}

# Out: the base box's ports sessions use (the session API, the egress proxy, Mongo, the shared and project services),
# RDS, the endpoints and S3. Nothing to the internet: no rule for it, and no route.
resource "aws_vpc_security_group_egress_rule" "guarded_to_base_box" {
  for_each = local.guarded ? merge(
    { session_api = [7691, 7691], egress_proxy = [7693, 7693], project_services = [42000, 42099] },
    local.mongo ? { mongo = [27017, 27017] } : {},
    { for name, s in var.shared_services : name => [s.port, s.port] },
  ) : {}

  security_group_id            = aws_security_group.guarded_sessions[0].id
  description                  = each.key
  referenced_security_group_id = aws_security_group.base_box.id
  ip_protocol                  = "tcp"
  from_port                    = each.value[0]
  to_port                      = each.value[1]
}

resource "aws_vpc_security_group_egress_rule" "guarded_to_postgres" {
  count = local.guarded && local.postgres ? 1 : 0

  security_group_id            = aws_security_group.guarded_sessions[0].id
  description                  = "Postgres"
  referenced_security_group_id = aws_security_group.database[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_egress_rule" "guarded_to_endpoints" {
  count = local.guarded ? 1 : 0

  security_group_id            = aws_security_group.guarded_sessions[0].id
  description                  = "ECR, CloudWatch Logs, Secrets Manager"
  referenced_security_group_id = aws_security_group.endpoints[0].id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

resource "aws_vpc_security_group_egress_rule" "guarded_to_s3" {
  count = local.guarded ? 1 : 0

  security_group_id = aws_security_group.guarded_sessions[0].id
  description       = "ECR image layers in S3"
  prefix_list_id    = data.aws_ec2_managed_prefix_list.s3[0].id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# In: the console to the session's ttyd, statusd and shell, as for any session.
resource "aws_vpc_security_group_ingress_rule" "guarded_session_ports" {
  for_each = local.guarded ? { ttyd = 7681, statusd = 7682, shell = 7684 } : {}

  security_group_id            = aws_security_group.guarded_sessions[0].id
  description                  = each.key
  referenced_security_group_id = aws_security_group.base_box.id
  ip_protocol                  = "tcp"
  from_port                    = each.value
  to_port                      = each.value
}

# The base box and RDS take a guarded session as they take any other.
resource "aws_vpc_security_group_ingress_rule" "base_box_from_guarded" {
  for_each = aws_vpc_security_group_egress_rule.guarded_to_base_box

  security_group_id            = aws_security_group.base_box.id
  description                  = "${each.key} from guarded sessions"
  referenced_security_group_id = aws_security_group.guarded_sessions[0].id
  ip_protocol                  = "tcp"
  from_port                    = each.value.from_port
  to_port                      = each.value.to_port
}

resource "aws_vpc_security_group_ingress_rule" "postgres_from_guarded" {
  count = local.guarded && local.postgres ? 1 : 0

  security_group_id            = aws_security_group.database[0].id
  description                  = "Postgres from guarded sessions"
  referenced_security_group_id = aws_security_group.guarded_sessions[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# The console's OpenID Connect signing key (console/oidcIssuer.mjs), made by the console the first time it signs a token
# for an MCP server (any server on Console settings whose auth is a signed token, not only production ones), so it is
# here whether or not prod_mcp is. Only the console reads it; a server reads the public half from the console's
# /.well-known/jwks.json.
resource "aws_secretsmanager_secret" "oidc_signing_key" {
  name                    = "${local.p}/oidc-signing-key"
  description             = "The console's OpenID Connect signing key, for the tokens its MCP relay adds. Only the console reads it"
  recovery_window_in_days = 0
}
